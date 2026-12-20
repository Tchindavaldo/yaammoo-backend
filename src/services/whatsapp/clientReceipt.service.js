// Question de réception au CLIENT sur WhatsApp (livraison sans scan, décision du 20/12/2026) :
// seule exception à « les clients ne reçoivent jamais de WhatsApp ». Template
// `yam_confirmation_reception` (à créer chez Meta, module rauval-backend), boutons de réponse
// rapide « Oui, reçue » / « Non » (payload `<orderId>:rcpt_yes|rcpt_no`). La réponse n'est prise
// que du numéro auquel la question est partie (`receiptCheck.waPhone`). Tant que le template
// n'est pas approuvé, l'envoi échoue (journalisé) : l'app (notification) et le chat du support
// restent les deux autres canaux. Doc : architecture/orders.md (« Livraison sans scan »).
const repos = require('../../repositories');
const { getOtpSettings } = require('../settings/settings.service');
const { normalizePhoneNumber } = require('../../utils/validator/validatePhoneNumber');
const { phoneOfUser } = require('./driver/driverDirectory');
const { onButton } = require('./webhookEvents.service');
const { send, sendText } = require('./merchantChannel');
const msg = require('./merchantMessages');

const TEMPLATE = 'yam_confirmation_reception';

/** Numéro WhatsApp E.164 du client : celui de son compte, sinon celui donné à la commande. */
const clientPhone = async order => {
  const user = await repos.users.getUserByIdSafe(order.userId).catch(() => null);
  const fromAccount = await phoneOfUser(user);
  if (fromAccount) return fromAccount;
  const raw = order.userData?.phoneNumber || order.delivery?.phone;
  if (!raw) return null;
  const { defaultCountryCode } = await getOtpSettings();
  return normalizePhoneNumber(String(raw), defaultCountryCode);
};

/**
 * Envoie la question au client. Variables : 1 boutique, 2 n° de commande, 3 plats, 4 jour (JJ/MM).
 * @returns {Promise<{ phone: string|null, sent: boolean }>}
 */
exports.askOnWhatsapp = async (order, shopName, day) => {
  const phone = await clientPhone(order);
  if (!phone) return { phone: null, sent: false };
  const r = await send(
    {
      to: phone,
      type: 'template',
      reference: `rcpt_${order.id}`,
      template: {
        name: TEMPLATE,
        language: 'fr',
        bodyParams: [shopName || 'la boutique', msg.ref(order), msg.plats(order), day],
        buttons: [{ payload: `${order.id}:rcpt_yes` }, { payload: `${order.id}:rcpt_no` }],
      },
    },
    `Confirmation de réception ${order.id}`
  );
  return { phone, sent: !!r.ok };
};

/** Boutons « Oui, reçue » / « Non » du template. Enregistré par adminAgent.registerAdminAgent. */
exports.registerReceiptButtons = () => {
  const reply = received => async ({ ref, event }) => {
    const { answer } = require('../order/receiptCheck.service');
    const r = await answer({ orderId: ref, received, via: 'whatsapp', phone: event.from });
    const text = r.ok
      ? received
        ? 'Merci, votre réponse est notée : commande bien reçue.'
        : "Merci, votre réponse est notée. L'équipe Yaammoo s'en occupe et pourra vous recontacter dans l'application."
      : r.error;
    await sendText(event.from, text);
  };
  onButton('rcpt_yes', reply(true));
  onButton('rcpt_no', reply(false));
};
