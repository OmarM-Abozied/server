const express = require("express");
const router = express.Router();
const notificationController = require("../controllers/notificationController");

router.get("/", notificationController.getNotifications);
router.put("/read/:id", notificationController.markAsRead);
router.put("/read-all", notificationController.markAllAsRead);

module.exports = router;
