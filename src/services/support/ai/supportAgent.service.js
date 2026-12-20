// Agent IA du support dans l'app : repond aux messages des utilisateurs (clients et
// marchands) dans les fils adresses a la PLATEFORME (sans boutique). Ce qui le depasse part
// en alerte WhatsApp aux super-administrateurs (outil escalate_to_admin), qui repondent par
// leur agent admin (action support_reply) : la reponse revient dans le chat de l'app.
// Appele par notifySupportMessage. Reponse postee avec l'auteur `support` (push + socket
// comme une reponse humaine). Doc : architecture/support.md.
const repos = require('../../../repositories');
const { chat } = require('../../ai/openrouter.client');
const { getAiSettings } = require('../../settings/settings.service');
const { emitSupportTyping } = require('../emitSupportMessage');
const { systemPrompt, threadMessages } = require('./supportAgentPrompt');
const tools = require('./supportAgentTools');

const MAX_ROUNDS = 4;
const HISTORY = 30;
const ESCALATED_REPLY = "Votre demande a été transmise à l'équipe Yaammoo. Elle vous répondra ici, dans l'application.";

// Un fil a la fois : les reponses gardent l'ordre ; le dernier message l'emporte.
const running = new Map();

const ACK = "Votre message est bien reçu. L'équipe Yaammoo vous répondra ici, dans l'application.";

/**
 * IA coupee ou en echec : le fil passe en suspens pour l'equipe (aucune alerte WhatsApp) et
 * la personne recoit un accusé, une seule fois (jamais de silence dans le chat).
 */
const suspend = async thread => {
  try {
    await repos.supportThreads.updateThread(thread.id, { status: 'pending' });
    if (thread.status === 'pending') return;
    const { postSupportMessageService } = require('../postSupportMessage.service');
    await postSupportMessageService(thread.id, { userId: thread.userId, text: ACK, author: 'support' }, { silent: true });
  } catch (e) {
    console.error(`❌ [SUPPORT-AI] suspens ${thread.id} : ${e.message}`);
  }
};

/** Boucle modele -> outils ; renvoie { text, escalated } ou null si le modele echoue. */
const think = async ({ thread, ai }) => {
  const [user, list] = await Promise.all([repos.users.getUserById(thread.userId).catch(() => null), repos.supportThreads.getMessagesByThread(thread.id)]);
  const receiptQuestions = await require('../../order/receiptCheck.service')
    .pendingForUser(thread.userId)
    .catch(() => []);
  const messages = [{ role: 'system', content: systemPrompt({ thread, user, receiptQuestions }) }, ...threadMessages(list.slice(-HISTORY))];
  const ctx = { thread, user, flags: {} };
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const r = await chat({ models: ai.models, messages, tools: tools.definitions, timeoutMs: ai.timeoutMs });
    if (!r.ok) return null;
    const calls = r.message.tool_calls || [];
    if (!calls.length) {
      const text = String(r.message.content || '').trim();
      return { text: text || (ctx.flags.escalated ? ESCALATED_REPLY : ''), escalated: !!ctx.flags.escalated };
    }
    messages.push({ role: 'assistant', content: r.message.content || '', tool_calls: calls });
    for (const call of calls) {
      const result = await tools.run(ctx, call.function?.name, call.function?.arguments);
      console.log(`[SUPPORT-AI] ${thread.id} · ${call.function?.name} (${r.model}) -> ${result.error ? `erreur : ${result.error}` : 'ok'}`);
      messages.push({ role: 'tool', tool_call_id: call.id, name: call.function?.name, content: JSON.stringify(result) });
    }
  }
  return ctx.flags.escalated ? { text: ESCALATED_REPLY, escalated: true } : null;
};

const answer = async ({ thread, ai }) => {
  emitSupportTyping({ userId: thread.userId, threadId: thread.id, typing: true });
  try {
    const result = await think({ thread, ai });
    // Le message de l'utilisateur est reste sans reponse : fil en suspens pour l'equipe.
    if (!result || !result.text) return void (await suspend(thread));
    // Import ici : postSupportMessage -> notifySupportMessage -> ce fichier (cycle).
    const { postSupportMessageService } = require('../postSupportMessage.service');
    await postSupportMessageService(thread.id, { userId: thread.userId, text: result.text, author: 'support' }, { silent: true });
  } catch (e) {
    console.error(`❌ [SUPPORT-AI] fil ${thread.id} : ${e.message}`);
    await suspend(thread);
  } finally {
    emitSupportTyping({ userId: thread.userId, threadId: thread.id, typing: false });
  }
};

/** File par fil : un message a la fois, le dernier du fil l'emporte. */
const enqueue = (thread, message, ai) => {
  const prev = running.get(thread.id) || Promise.resolve();
  const next = prev.then(async () => {
    const msgs = await repos.supportThreads.getMessagesByThread(thread.id);
    if (msgs[msgs.length - 1]?.id !== message.id) return;
    // Statut relu : l'equipe a pu reprendre ou rendre la main entre-temps.
    const fresh = (await repos.supportThreads.getThreadById(thread.id)) || thread;
    await answer({ thread: fresh, ai });
  });
  const safe = next.catch(e => console.error(`❌ [SUPPORT-AI] fil ${thread.id} : ${e.message}`));
  running.set(thread.id, safe);
  safe.finally(() => running.get(thread.id) === safe && running.delete(thread.id));
};

/**
 * Message d'un utilisateur dans un fil de la plateforme : l'agent repond en arriere-plan,
 * meme si le fil est en suspens (il aide sur le simple, l'equipe est deja saisie). IA coupee :
 * fil en suspens + accusé. Seul un cas urgent alerte l'admin sur WhatsApp.
 */
exports.handleUserMessage = async ({ thread, message }) => {
  const ai = await getAiSettings();
  if (!ai.enabled) return void (await suspend(thread));
  enqueue(thread, message, ai);
};

/**
 * L'equipe rend la main a l'agent : fil `open`, et si le dernier message est celui de
 * l'utilisateur (reste sans reponse), l'agent y repond tout de suite.
 */
exports.resumeThread = async threadId => {
  const thread = await repos.supportThreads.getThreadById(threadId);
  if (!thread) return { success: false, message: 'Discussion introuvable', notFound: true };
  const updated = await repos.supportThreads.updateThread(threadId, { status: 'open' });
  const msgs = await repos.supportThreads.getMessagesByThread(threadId);
  const last = msgs[msgs.length - 1];
  const ai = await getAiSettings();
  const replying = !!last && last.author !== 'support' && ai.enabled && !updated.fastFood;
  if (replying) enqueue(updated, last, ai);
  return { success: true, data: updated, agentReplying: replying };
};
