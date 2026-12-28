// Boucle commune des agents IA WhatsApp (marchand : merchantAgent.service, livreur :
// driverAgent.service) : modèle -> outils (6 tours max) -> réponse finale en message libre,
// et file d'attente par numéro. Doc : architecture/whatsapp-ai.md.
const repos = require('../../../repositories');
const { chat } = require('../../ai/openrouter.client');
const { sendText } = require('../merchantChannel');

// Tours modèle -> outils au plus par message reçu (garde-fou contre une boucle).
const MAX_ROUNDS = 6;
// Boutons recopiés du journal (« [Boutons : Confirmer / Annuler] ») : du texte, sans aucun effet.
const FAKE_BUTTONS_RE = /\[\s*boutons?\s*:/i;

/**
 * Un appel au modèle, refait UNE fois s'il échoue (délai dépassé, erreur OpenRouter) ou ne
 * répond rien : sans effet de bord, les outils ne tournent qu'après.
 */
const ask = async params => {
  const first = await chat(params);
  if (first.ok && (first.message.tool_calls?.length || String(first.message.content || '').trim())) return first;
  console.warn(`⚠️ [AI] nouvel essai du modèle (${first.error || 'réponse vide'})`);
  const second = await chat(params);
  return second.ok ? second : first;
};

/**
 * Aucune réponse du modèle : message de repli (texte ou fonction), et cause écrite dans
 * app_errors (scope whatsapp_ai) : elle se retrouve sans les journaux du serveur.
 */
const giveUp = async ({ event, ctx, fallback, code, cause }) => {
  console.warn(`⚠️ [AI] ${event.from} : ${cause}`);
  if (!ctx.flags.replied) await sendText(event.from, typeof fallback === 'function' ? fallback() : fallback);
  await repos.appErrors.record({ scope: 'whatsapp_ai', code, message: cause, context: { phone: event.from, messageId: event.messageId, type: event.type, repliEnvoye: !ctx.flags.replied } });
};

/**
 * Fait répondre le modèle à `messages` (système + historique) avec les outils `tools`
 * ({ definitions, run(ctx, name, args) }). Un outil qui a déjà écrit à l'interlocuteur pose
 * `ctx.flags.replied` : le message de repli n'est alors pas envoyé.
 * `fallback` : texte de repli, ou fonction qui le renvoie.
 * `finalize(text)` (facultatif) : dernier contrôle avant l'envoi ; renvoie { text } à envoyer,
 * { error } (rendu au modèle, qui réécrit) ou { drop: true } (rien n'est envoyé).
 */
exports.converse = async ({ event, ctx, messages, tools, ai, fallback, finalize }) => {
  if (messages[messages.length - 1]?.role !== 'user') messages.push({ role: 'user', content: event.text || `[${event.type}]` });
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const r = await ask({ models: ai.models, messages, tools: tools.definitions, timeoutMs: ai.timeoutMs });
    if (!r.ok) {
      await giveUp({ event, ctx, fallback, code: 'model_failed', cause: `modèle en échec après 2 essais : ${r.error}` });
      return;
    }
    const calls = r.message.tool_calls || [];
    if (!calls.length) {
      // Le modèle recopie parfois le format de l'historique « [18/11 21:33] » : retiré.
      const text = String(r.message.content || '')
        .replace(/^\s*(\[\d{1,2}\/\d{1,2}(\/\d{2,4})?,? \d{1,2}[:h]\d{2}\]\s*)+/, '')
        .trim();
      if (text) {
        let f = finalize ? await finalize(text) : { text };
        if (f.drop) return;
        if (!f.error && FAKE_BUTTONS_RE.test(f.text)) f = { error: "Message non envoyé : tu as écrit des boutons à la main, ils n'existent pas. Pour une action à confirmer, appelle l'outil qui la propose ; sinon réécris sans boutons." };
        if (f.error) {
          console.warn(`⚠️ [AI] ${event.from} : réponse refusée, à réécrire`);
          messages.push({ role: 'assistant', content: text }, { role: 'user', content: `(consigne de Yaammoo, pas de l'interlocuteur) ${f.error}` });
          continue;
        }
        await sendText(event.from, f.text, 'ai');
      } else if (!ctx.flags.replied) {
        // Réponse vide du modèle : jamais de silence, message de repli (vécu le 18/11/2026).
        await giveUp({ event, ctx, fallback, code: 'empty_reply', cause: `réponse vide après 2 essais (${r.model})` });
      }
      return;
    }
    messages.push({ role: 'assistant', content: r.message.content || '', tool_calls: calls });
    for (const call of calls) {
      const result = await tools.run(ctx, call.function?.name, call.function?.arguments);
      console.log(`[AI] ${event.from} · ${call.function?.name} (${r.model}) -> ${result.error ? `erreur : ${result.error}` : 'ok'}`);
      messages.push({ role: 'tool', tool_call_id: call.id, name: call.function?.name, content: JSON.stringify(result) });
    }
  }
  await giveUp({ event, ctx, fallback, code: 'too_many_rounds', cause: `${MAX_ROUNDS} tours sans réponse finale` });
};

/** Exécute un appel d'outil avec les `handlers` donnés. Renvoie toujours un objet (erreur comprise). */
exports.runTool = async (handlers, ctx, name, rawArgs) => {
  const handler = handlers[name];
  if (!handler) return { error: `Outil inconnu : ${name}` };
  let args = {};
  try {
    args = typeof rawArgs === 'string' && rawArgs.trim() ? JSON.parse(rawArgs) : rawArgs || {};
  } catch {
    return { error: 'Arguments JSON invalides.' };
  }
  try {
    return await handler(ctx, args);
  } catch (e) {
    console.error(`❌ [AI] outil ${name} : ${e.message}`);
    return { error: `Échec de l'outil ${name}.` };
  }
};

/** Définition d'un outil (function calling). */
exports.fn = (name, description, properties = {}, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } },
});

// Paramètres des listes de commandes en cours (list_orders, list_my_orders).
exports.searchParams = {
  statuts: { type: 'array', items: { type: 'string', enum: ['pending', 'processing', 'finished', 'delivering'] }, description: 'Filtre parmi les statuts en cours (absent = tous les en cours)' },
  page: { type: 'integer', description: 'Page (1 par défaut)' },
};

// Un message à la fois par numéro : les réponses gardent l'ordre de la conversation.
// Plusieurs messages envoyés d'affilée : seul le DERNIER déclenche une réponse (il voit
// les précédents dans l'historique), les autres sont sautés.
const queues = new Map();
const latest = new Map();
exports.enqueue = (phone, messageId, task) => {
  latest.set(phone, messageId);
  const run = () => (latest.get(phone) === messageId ? task() : null);
  const prev = queues.get(phone) || Promise.resolve();
  const next = prev.then(run).catch(e => console.error(`❌ [AI] agent ${phone} : ${e.message}`));
  queues.set(phone, next);
  next.finally(() => {
    if (queues.get(phone) !== next) return;
    queues.delete(phone);
    latest.delete(phone);
  });
};
