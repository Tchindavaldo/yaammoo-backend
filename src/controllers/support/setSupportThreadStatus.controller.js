const { setSupportThreadStatusService } = require('../../services/support/setSupportThreadStatus.service');

exports.setSupportThreadStatusController = async (req, res) => {
  try {
    const response = await setSupportThreadStatusService(req.params.id, req.body?.status);
    const status = response.success ? 200 : response.notFound ? 404 : 400;
    return res.status(status).json(response);
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || 'Erreur serveur lors du changement de statut.' });
  }
};
