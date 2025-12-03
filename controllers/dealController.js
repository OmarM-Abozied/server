const Deal = require("../models/dealModel");
const Property = require("../models/propertyModel");

// Create a deal (offer)
exports.createDeal = async (req, res) => {
  try {
    const { property: propertyId, offerPrice } = req.body;
    const buyerId = req.user?.id; // ناخدها من الـ JWT بس للأمان

    if (!propertyId || !buyerId || !offerPrice) {
      return res
        .status(400)
        .json({ message: "property, buyer and offerPrice are required" });
    }

    // تأكد إن الـ property موجود
    const property = await Property.findById(propertyId);
    if (!property) {
      return res.status(404).json({ message: "Property not found" });
    }

    // seller من العقار نفسه
    const seller = property.seller;

    // ما ينفعش المشتري يبقى نفسو البائع
    if (seller.toString() === buyerId) {
      return res
        .status(400)
        .json({ message: "Seller cannot create a deal with themselves" });
    }

    const deal = new Deal({
      property: propertyId,
      buyer: buyerId,
      seller,
      offerPrice,
      status: "pending",
    });

    await deal.save();
    res.status(201).json({ message: "Deal created", deal });
  } catch (err) {
    res.status(500).json({ message: "Server error", error: err.message });
  }
};

// Get deals for a user (buyer or seller)
exports.getDealsForUser = async (req, res) => {
  try {
    const userId = req.user?.id; // من التوكن بس

    const deals = await Deal.find({
      $or: [{ buyer: userId }, { seller: userId }],
    })
      .populate("property")
      .populate("buyer", "name email")
      .populate("seller", "name email")
      .sort({ createdAt: -1 });

    res.json(deals);
  } catch (err) {
    res.status(500).json({ message: "Server error" });
  }
};

// Get deal by id
exports.getDealById = async (req, res) => {
  try {
    const deal = await Deal.findById(req.params.id)
      .populate("property")
      .populate("buyer", "name email")
      .populate("seller", "name email")
      .populate("messages.sender", "name email");

    if (!deal) return res.status(404).json({ message: "Deal not found" });

    // تحقق إن المستخدم طرف في الصفقة (buyer أو seller)
    if (
      deal.buyer.toString() !== req.user.id &&
      deal.seller.toString() !== req.user.id
    ) {
      return res
        .status(403)
        .json({ message: "Not authorized to view this deal" });
    }

    res.json(deal);
  } catch (err) {
    res.status(500).json({ message: "Server error" });
  }
};

// Add message to deal
exports.sendMessage = async (req, res) => {
  try {
    const deal = await Deal.findById(req.params.id);
    if (!deal) return res.status(404).json({ message: "Deal not found" });

    // تحقق إن المرسل طرف في الصفقة
    if (
      deal.buyer.toString() !== req.user.id &&
      deal.seller.toString() !== req.user.id
    ) {
      return res
        .status(403)
        .json({ message: "Not authorized to send messages in this deal" });
    }

    const text = req.body.text;
    if (!text) return res.status(400).json({ message: "Text is required" });

    deal.messages.push({ sender: req.user.id, text });
    await deal.save();

    res.json({ message: "Message sent", messages: deal.messages });
  } catch (err) {
    res.status(500).json({ message: "Server error" });
  }
};

// Update deal status (accept/reject)
exports.updateDealStatus = async (req, res) => {
  try {
    const { status } = req.body;
    if (!["pending", "accepted", "rejected"].includes(status)) {
      return res.status(400).json({ message: "Invalid status" });
    }

    const deal = await Deal.findById(req.params.id);
    if (!deal) return res.status(404).json({ message: "Deal not found" });

    // بس البائع يقدر يغير الحالة
    if (deal.seller.toString() !== req.user.id) {
      return res
        .status(403)
        .json({ message: "Only the seller can update deal status" });
    }

    deal.status = status;
    await deal.save();

    // إذا تم قبول الصفقة وفيه إيداع مدفوع، إنشاء العقد تلقائياً
    if (status === "accepted" && deal.depositPayment?.status === "paid" && !deal.contract) {
      const Contract = require("../models/contractModel");
      
      const finalPrice = deal.finalPrice || deal.offerPrice;
      const depositAmount = deal.depositPayment.amount || 0;
      const remainingAmount = finalPrice - depositAmount;
      
      // إنشاء خطة دفع أساسية (3 أقساط)
      const installments = 3;
      const installmentAmount = Math.round(remainingAmount / installments);
      const paymentPlan = [];
      
      for (let i = 0; i < installments; i++) {
        paymentPlan.push({
          amount: i === installments - 1 ? remainingAmount - (installmentAmount * (installments - 1)) : installmentAmount,
          dueDate: new Date(Date.now() + (i + 1) * 30 * 24 * 60 * 60 * 1000),
          status: "pending",
        });
      }
      
      const contract = await Contract.create({
        contractNumber: `CON-${Date.now()}-${deal._id.toString().slice(-6)}`,
        deal: deal._id,
        buyer: deal.buyer,
        seller: deal.seller,
        property: deal.property,
        totalPrice: finalPrice,
        paymentPlan,
        status: "draft",
      });
      
      deal.contract = contract._id;
      await deal.save();
    }

    res.json({ message: "Deal updated", deal });
  } catch (err) {
    res.status(500).json({ message: "Server error" });
  }
};
