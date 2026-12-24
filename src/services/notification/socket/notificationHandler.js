const { markNotificationAsReadService } = require('../request/markNotificationAsRead.services');
const { isProven } = require('../../socket/provenSockets');
const listen = require('../../socket/listen');

module.exports = (socket, io) => {
  listen(socket, 'isReadNotification', async payload => {
    const { userId, notificationId, notificationIdGroup } = payload || {};
    if (!isProven(socket, userId)) return;
    await markNotificationAsReadService({ userId, notificationId, notificationIdGroup, io });
  });
};
