// ============================================================================
// postTransactionService — Façade vers l'orchestrateur
// ============================================================================
const repos = require('../../repositories');
const { getIO } = require('../../socket');
const { validateTransactionCreation } = require('../../utils/validator/validateTransactionCreation');
const { validateExpressDelivery } = require('../../utils/validator/validateExpressDelivery');
const { validateDeliveryContact } = require('../../utils/validator/validateDeliveryContact');
const { validateOrderLeadTime } = require('../../utils/validator/validateOrderLeadTime');
const { validatePaymentAmount } = require('../../utils/validator/validatePaymentAmount');
const mobilewalletService = require('./mobilewalletService');
const { toPayNetwork } = require('../../utils/mobileNetwork');
const { generateId } = require('../../repositories/idGen');
const { createOrderService } = require('../order/createOrder');
const { updateOrders } = require('../order/updateOrders.service');
const { creditMerchantForItem } = require('./creditMerchant.service');
const { precheckSettlement } = require('../order/settlementPrecheck.service');
const { isAppleReviewClient, isTestClient, getPaymentAggregator } = require('../settings/settings.service');

const log = console;

// `req` sert uniquement à lire le header `x-app-version` : le bypass Apple Review
// ne s'applique qu'à la build exactement en cours de review (réglage `settings`,
// modifiable à chaud). Absent sur un appel interne → aucun bypass.
exports.postTransactionService = async (data, req) => {
  const io = getIO();
  const { amount, currentAmount, payBy, userId, phone, email, network, items } = data;

  const logPrefix = `[Transaction] userId=${userId}`;

  try {
    log.info(`${logPrefix} → Création transaction: payBy=${payBy}, amount=${amount}`);

    // Validation
    const errors = validateTransactionCreation(data);
    if (errors.length > 0) {
      log.warn(`${logPrefix} ❌ Validation échouée:`);
      errors.forEach(err => {
        log.warn(`  - ${err.field}: ${err.message}`);
      });
      return { success: false, httpStatus: 400, message: errors };
    }

    // Le panier est LIBRE : un user peut mélanger les modes et les créneaux, y
    // compris chez une même boutique. Chaque combinaison distincte est une course
    // distincte, et le groupement de `validatePaymentAmount` facture exactement
    // le bon nombre de courses — il n'y a donc rien à interdire ici.
    //
    // Seule contradiction refusée, AVANT tout paiement (encaisser puis refuser
    // obligerait à rembourser) : une livraison express portant une heure.
    const expressError = validateExpressDelivery(items);
    if (expressError) {
      log.warn(`${logPrefix} ❌ Livraison express invalide: ${expressError}`);
      return { success: false, httpStatus: 400, message: expressError };
    }

    // Livraison : numéro + description, ou adresse avec note vocale (décision du 24/12/2026).
    const contactError = validateDeliveryContact(items);
    if (contactError) {
      log.warn(`${logPrefix} ❌ Livraison incomplète: ${contactError}`);
      return { success: false, httpStatus: 400, message: contactError };
    }

    // Heure limite du créneau (`orderLeadTime`), contrôlée ici au paiement : l'app ne la
    // vérifie qu'au choix du créneau (décision du 22/12/2026, boutiques relais).
    const leadError = await validateOrderLeadTime(items);
    if (leadError) {
      log.warn(`${logPrefix} ❌ Créneau fermé: ${leadError}`);
      return { success: false, httpStatus: 400, message: leadError };
    }

    // remainingAmount calculé si paiement mobileApp partiel
    const isPartialPayment = payBy === 'mobileApp' && amount < currentAmount;
    if (isPartialPayment) {
      data.remainingAmount = +(currentAmount - amount).toFixed(2);
    }

    // Cohérence du montant — AVANT tout paiement. `amount` et `items[].total`
    // viennent du client : le backend RECALCULE chaque total (livraison incluse
    // si non offerte, verdict serveur pour l'offre), gère le panier groupé, puis
    // vérifie amount == Σtotal. Exclu pour un paiement partiel.
    if (!isPartialPayment) {
      const bonusCode = (Array.isArray(items) ? items : []).find(o => o && o.bonusCode)?.bonusCode;
      const amountError = await validatePaymentAmount(amount, items, { userId, bonusCode });
      if (amountError) {
        log.warn(`${logPrefix} ❌ Montant incohérent: ${amountError}`);
        // Total/montant qui ne correspondent plus (panier resté ouvert : fin de
        // campagne, prix changés) : le message clair, et l'app recharge
        // boutiques et panier. Les autres refus (bonus non finançable…) gardent
        // leur texte.
        if (/^(Total|Montant) incohérent/.test(amountError)) {
          const fastFoodIds = [...new Set((Array.isArray(items) ? items : []).map(o => o?.fastFoodId).filter(Boolean))];
          return { success: false, httpStatus: 422, code: 'price_changed', message: 'Les prix de livraison de cette boutique viennent de changer. Rafraîchis la page et refais ta commande.', fastFoodIds };
        }
        return { success: false, httpStatus: 400, message: amountError };
      }
    }

    // =========================================================================
    // Apple Review Mode : bypass total MobileWallet → createOrder direct.
    // Déclenché par ÉGALITÉ STRICTE entre le header `x-app-version` du client et
    // le réglage `apple_version_review_mode`, OU par une version listée dans
    // `test_app_version` (builds de test, migration 056), OU un user listé dans
    // `test_user_ids` (migration 057) — les autres paient.
    // Même réponse (`appleReviewMode: true`) : l'app saute alors l'écran USSD.
    // =========================================================================
    const freeReason = payBy !== 'mobilemoney' ? null : (await isAppleReviewClient(req)) ? 'apple_version_review_mode' : (await isTestClient(req, userId)) ? 'test_app_version/test_user_ids' : null;
    if (freeReason) {
      log.info(`${logPrefix} ${freeReason} → createOrder direct sans paiement`);
      const orders = Array.isArray(items) ? items : [];
      const toUpdate = orders.filter(o => o && o.id);
      const toCreate = orders.filter(o => o && !o.id);

      // ── Trace panier : d'où part chaque commande ────────────────────────────
      log.info(`${logPrefix} [panier] ${orders.length} cmd reçue(s) → ${toUpdate.length} à mettre à jour, ${toCreate.length} à créer`);
      orders.forEach((o, i) => {
        log.info(
          `${logPrefix} [panier] #${i + 1} id=${o?.id || '∅ (nouvelle)'} fastFoodId=${o?.fastFoodId} menu=${o?.menu?.id || '?'} qty=${o?.quantity} total=${o?.total} statusEnvoyé=${o?.status || '∅'} livraison=${o?.delivery?.status === true ? `${o?.delivery?.type}/${o?.delivery?.date}${o?.delivery?.time ? '/' + o.delivery.time : ''}` : 'retrait'}`
        );
      });

      // Le retour de `updateOrders` est AUTORITAIRE : en cas d'échec (stock
      // insuffisant, validation…), les commandes restent en `pendingToBuy` —
      // donc dans le panier du client — et `settleDelivery` n'a pas tourné.
      // On ABANDONNE ici : créditer le marchand et enregistrer un paiement pour
      // des commandes que le backend considère lui-même comme non payées créerait
      // de l'argent en trop (crédit sur le total client, faute de règlement) et
      // renverrait un faux succès au front.
      if (toUpdate.length > 0) {
        const upd = await updateOrders(toUpdate, userId);
        if (!upd?.success) {
          log.error(`${logPrefix} [panier] ❌ updateOrders ÉCHEC: ${upd?.message} → ABANDON : aucun crédit marchand, aucune transaction, panier laissé intact`);
          return { success: false, httpStatus: 400, message: upd?.message || 'Mise à jour des commandes impossible' };
        } else {
          log.info(`${logPrefix} [panier] ✓ updateOrders OK: ${upd.message}`);
          (upd.data || []).forEach(o => {
            log.info(`${logPrefix} [panier]   id=${o?.id} status=${o?.status} groupId=${o?.groupId || '∅'} rank=${o?.rank ?? '∅'}`);
          });
        }
      }
      const createdIdByOrder = new Map();
      for (const order of toCreate) {
        const created = await createOrderService({ ...order, userId });
        const createdId = created?.data?.id || created?.id || '?';
        if (createdId !== '?') createdIdByOrder.set(order, createdId);
        log.info(`${logPrefix} [panier] + commande créée id=${createdId} fastFoodId=${order?.fastFoodId}`);
      }
      // ⚠️ Aucun argent encaissé : le crédit est tracé SANS agrégateur, donc
      // hors portefeuille (ni affiché ni retirable). Sinon un retrait de test
      // puiserait dans l'argent réel des autres marchands chez MobileWallet.
      for (const item of orders) {
        await creditMerchantForItem({ item, clientUserId: userId, payment: null, orderId: createdIdByOrder.get(item) || null }).catch(e => log.error(`${logPrefix} ❌ Crédit marchand échoué: ${e.message}`));
      }

      const totalAmount = orders.reduce((sum, o) => sum + (Number(o.total) || 0), 0);
      const menuName = orders[0]?.menu?.name || orders[0]?.menu?.titre || 'Commande';
      const name = orders.length > 1 ? `${menuName} (+${orders.length - 1})` : menuName;
      await repos.transactions.create({
        type: 'payment',
        userId,
        amount: totalAmount,
        name,
        payBy: network || 'mobilemoney',
      });

      log.info(`${logPrefix} ✓ Sans paiement (${freeReason}) : commandes créées, transaction enregistrée`);
      return { success: true, appleReviewMode: true };
    }

    // =========================================================================
    // Appel MobileWallet si payBy === 'mobilemoney'
    // =========================================================================
    if (payBy === 'mobilemoney') {
      // Le réseau réel vient de MobileWallet (/operators/predict sur le numéro) :
      // le choix de l'utilisateur peut être faux. Repli sur son choix si la
      // détection échoue ou ne reconnaît pas le numéro.
      const predicted = await mobilewalletService.predictOperator({ phone }).catch(e => ({ success: false, message: e.message }));
      const predictedNetwork = predicted?.success ? toPayNetwork(predicted.network) : null;
      log.info(`${logPrefix} predict ${phone} -> ${JSON.stringify(predicted)}`);
      if (predictedNetwork && toPayNetwork(network) !== predictedNetwork) {
        log.warn(`${logPrefix} Réseau corrigé par predict : choisi=${network} → réel=${predictedNetwork}`);
      }
      const networkName = predictedNetwork || network || 'Orangemoney';
      const callPayloadLog = {
        amount,
        phone,
        network: networkName,
        email,
        userId,
      };

      // =======================================================================
      // Pré-check stock AVANT de débiter le client (UX : échouer tôt).
      // On somme les quantités par menu.id (gère le même plat en double + les
      // restos différents), puis on compare au stock BRUT du menu.
      // stock === null → menu illimité → on laisse passer (comme le SQL).
      // Le check atomique au verdict (create/update) reste le garde-fou final.
      // =======================================================================
      const qtyByMenu = {};
      for (const it of Array.isArray(items) ? items : []) {
        const menuId = it?.menu?.id;
        if (!menuId) continue;
        qtyByMenu[menuId] = (qtyByMenu[menuId] || 0) + (Number(it.quantity) || 1);
      }

      for (const [menuId, qty] of Object.entries(qtyByMenu)) {
        const { exists, stock } = await repos.menus.getRawStock(menuId);
        if (!exists) {
          log.warn(`${logPrefix} ❌ Pré-check stock: menu introuvable (${menuId})`);
          return { success: false, httpStatus: 409, code: 'insufficient_stock', message: `Menu introuvable : ${menuId}` };
        }
        // stock null = illimité → OK
        if (stock !== null && stock < qty) {
          log.warn(`${logPrefix} ❌ Pré-check stock insuffisant: menu=${menuId}, demandé=${qty}, dispo=${stock}`);
          return {
            success: false,
            httpStatus: 409,
            code: 'insufficient_stock',
            message: `Stock insuffisant. Stock disponible : ${stock} (demandé : ${qty})`,
          };
        }
      }
      log.info(`${logPrefix} ✓ Pré-check stock OK (${Object.keys(qtyByMenu).length} menu(s))`);

      // Règlement simulé AVANT d'encaisser : une commande qu'on ne saurait pas
      // répartir (course ≠ tarif du créneau, marge négative, calcul en échec)
      // est refusée ici, sans demande USSD.
      const precheck = await precheckSettlement({ orders: items, userId, bonusCode: (Array.isArray(items) ? items : []).find(o => o && o.bonusCode)?.bonusCode, payment: { network: networkName } }).catch(e => ({ code: 'settlement_failed', message: 'Paiement refusé : vérification du montant impossible. Réessaie.', detail: e.message }));
      if (precheck) {
        log.error(`${logPrefix} ❌ Pré-check règlement refusé (${precheck.code}) : ${precheck.detail}`);
        await repos.appErrors.record({ scope: 'payment_precheck', code: precheck.code, message: `Paiement refusé avant USSD : ${precheck.detail}`, userId, fastFoodId: items?.[0]?.fastFoodId, context: { amount, network: networkName, items, suggestions: precheck.suggestions ?? null } });
        // `fastFoodIds` : boutiques du panier, que l'app recharge (prix à jour)
        // quel que soit le refus. Champ additif, ignoré des anciennes apps.
        const fastFoodIds = [...new Set((Array.isArray(items) ? items : []).map(o => o?.fastFoodId).filter(Boolean))];
        return { success: false, httpStatus: 422, code: precheck.code, message: precheck.message, fastFoodIds };
      }
      log.info(`${logPrefix} ✓ Pré-check règlement OK`);

      // ID UNIQUE de CE paiement (= end_user_ref MobileWallet). On l'utilise
      // pour retrouver le contexte au verdict de façon DÉTERMINISTE, quel que
      // soit le tx_id que MobileWallet attribue. Une transaction = un paymentRef.
      const paymentRef = generateId();
      // Agrégateur figé pour CE paiement : le verdict, le règlement et le crédit
      // marchand liront celui-ci, même si la base change entre-temps.
      const aggregator = await getPaymentAggregator();

      // Persister le contexte AVANT l'appel MobileWallet : si /pay timeout mais
      // que MobileWallet traite quand même, le webhook retrouvera le contexte.
      try {
        await repos.pendingPayments.create(paymentRef, {
          userId,
          items, // tableau de commandes complètes (chacune avec son fastFoodId)
          amount,
          phone,
          network: networkName,
          email,
          aggregator,
        });
        log.debug(`${logPrefix} Contexte persisté ref=${paymentRef} → userId=${userId}, nbCommandes=${Array.isArray(items) ? items.length : 0}`);
      } catch (e) {
        log.error(`${logPrefix} ❌ Échec persistance pending_payment: ${e.message}`);
        throw e;
      }

      log.info(`${logPrefix} → Appel MobileWallet /pay: ref=${paymentRef}, amount=${amount}, network=${networkName}, phone=${phone}`);

      const startTime = Date.now();
      let mwResult;
      try {
        mwResult = await mobilewalletService.pay({
          // Montant TTC affiché au client. MobileWallet prélève sa commission
          // DEDANS : lui envoyer un montant amputé sous-facturerait le client.
          amount,
          phone,
          network: networkName,
          email,
          userId,
          paymentRef,
          aggregator,
        });
        const duration = Date.now() - startTime;
        log.info(`${logPrefix} ✓ Réponse MobileWallet reçue en ${duration}ms`);
      } catch (error) {
        const duration = Date.now() - startTime;
        log.error(`${logPrefix} ❌ Erreur appel MobileWallet après ${duration}ms: ${error.message}`);
        // Init échouée (timeout/réseau) : on ne marque PAS cancelled — MobileWallet
        // peut quand même avoir traité le paiement et envoyer un webhook. Le
        // contexte reste 'pending' pour que le verdict le retrouve.
        throw error;
      }

      // Init OK = status 'ussd_sent', QUEL QUE SOIT `success` : avec pawaPay,
      // MobileWallet renvoie success=false tant que le paiement n'est pas réglé
      // (DigiKUNTZ renvoyait true). Se fier à `success` annulait le paiement en
      // cours et affichait la demande de validation en toast d'erreur.
      const initOk = mwResult.status === 'ussd_sent';
      if (!initOk) {
        log.warn(`${logPrefix} MobileWallet erreur: success=${mwResult.success}, code=${mwResult.code}, message=${mwResult.message}`);
        // Refus EXPLICITE de MobileWallet → aucun paiement ne sera traité → cancel.
        await repos.pendingPayments.markSettled(paymentRef, 'cancelled').catch(e => log.error(`${logPrefix} ❌ markSettled(cancelled) échoué: ${e.message}`));
        return {
          success: false,
          status: mwResult.status || 'error',
          httpStatus: mwResult.httpStatus || 502,
          message: mwResult.message,
          code: mwResult.code,
          retry_after_s: mwResult.retry_after_s,
          last_status: mwResult.last_status,
        };
      }

      // Succès init : attacher le tx_id MobileWallet au contexte (idempotence verdict).
      const mw_transaction_id = mwResult.transaction_id;
      log.info(`${logPrefix} ✓ MobileWallet success=${mwResult.success}, status=${mwResult.status}, transaction_id=${mw_transaction_id}`);

      await repos.pendingPayments.setMwTransactionId(paymentRef, mw_transaction_id).catch(e => log.error(`${logPrefix} ❌ setMwTransactionId échoué: ${e.message}`));

      log.info(`${logPrefix} ✓ Transaction initiée, en attente de webhook/socket`);

      // On renvoie au frontend la MÊME réponse que MobileWallet (success,
      // status, message, transaction_id, code) + `ussd_code` : code à composer
      // si la demande de PIN n'arrive pas (ex. *126#). `payment_number` n'existe
      // plus côté MobileWallet.
      return {
        success: true, // init OK (cf. initOk)
        status: mwResult.status, // 'ussd_sent'
        message: mwResult.message, // "Composez #150*50# ..."
        transaction_id: mw_transaction_id, // "IN960#260613155908"
        code: mwResult.code, // 200
        ussd_code: mwResult.ussd_code,
      };
    }

    // =========================================================================
    // Chemin normal (paiement non Mobile Money)
    // =========================================================================
    log.info(`${logPrefix} Chemin paiement non-MobileWallet (payBy=${payBy})`);
    const transaction = await repos.transactions.create(data);
    log.info(`${logPrefix} ✓ Transaction créée: id=${transaction.id}`);

    io.to(data.userId).emit('newTransaction', {
      message: 'nouvelle transaction',
      data: transaction,
    });
    log.info(`${logPrefix} ✓ Socket newTransaction émis`);

    return {
      success: true,
      data: transaction,
      message: 'transaction ajoutée avec succès',
    };
  } catch (error) {
    log.error(`${logPrefix} ❌ Erreur postTransactionService: ${error.message}`, error);
    return {
      success: false,
      httpStatus: 500,
      message: error.message || 'Erreur lors de la création de la transaction',
    };
  }
};
