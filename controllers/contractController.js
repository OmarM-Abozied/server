const Contract = require("../models/contractModel");
const Deal = require("../models/dealModel");
const Property = require("../models/propertyModel");

// Create contract (only from an accepted deal)
exports.createContract = async (req, res) => {
  try {
    const { deal: dealId, totalPrice, paymentPlan } = req.body;
    const deal = await Deal.findById(dealId);
    if (!deal) return res.status(404).json({ message: "Deal not found" });

    // deal لازم يكون مقبول
    if (deal.status !== "accepted") {
      return res
        .status(400)
        .json({ message: "Deal must be accepted before creating a contract" });
    }

    // تحقق إن المستخدم هو buyer أو seller
    if (
      deal.buyer.toString() !== req.user.id &&
      deal.seller.toString() !== req.user.id
    ) {
      return res
        .status(403)
        .json({ message: "Not authorized to create contract for this deal" });
    }

    const contract = new Contract({
      deal: dealId,
      buyer: deal.buyer,
      seller: deal.seller,
      property: deal.property,
      totalPrice,
      paymentPlan: Array.isArray(paymentPlan) ? paymentPlan : [],
    });

    await contract.save();
    res.status(201).json({ message: "Contract created", contract });
  } catch (err) {
    res.status(500).json({ message: "Server error", error: err.message });
  }
};

// Get contracts for a user
exports.getContractsForUser = async (req, res) => {
  try {
    const userId = req.user?.id;

    const contracts = await Contract.find({
      $or: [{ buyer: userId }, { seller: userId }],
    })
      .populate("deal property buyer seller")
      .sort({ createdAt: -1 });

    res.json(contracts);
  } catch (err) {
    res.status(500).json({ message: "Server error" });
  }
};

// Sign contract (buyer/seller sign separately)
exports.signContract = async (req, res) => {
  try {
    const contract = await Contract.findById(req.params.id)
      .populate('deal')
      .populate('property');
    if (!contract)
      return res.status(404).json({ message: "Contract not found" });

    // تحقق إن الموقع هو buyer أو seller
    if (contract.buyer.toString() === req.user.id) {
      contract.signed.buyer = true;
    } else if (contract.seller.toString() === req.user.id) {
      contract.signed.seller = true;
    } else {
      return res
        .status(403)
        .json({ message: "Not authorized to sign this contract" });
    }

    await contract.save();

    // ✅ لو الطرفين وقعوا، حدّث حالة العقار لـ sold أو rented
    if (contract.signed.buyer && contract.signed.seller) {
      const propertyId = contract.property?._id || contract.property;
      
      if (propertyId) {
        // تحديد الحالة الجديدة بناءً على نوع العرض في العقار (بيع أو إيجار)
        const property = contract.property;
        const listingStatus = property?.listingStatus;
        
        // لو العقار للإيجار فقط، يبقى rented، غير كده sold
        const newStatus = listingStatus === 'rent' ? 'rented' : 'sold';
        
        await Property.findByIdAndUpdate(propertyId, { 
          status: newStatus 
        });
        
        console.log(`✅ Property ${propertyId} marked as ${newStatus} after contract signing`);
      }
    }

    res.json({ message: "Contract signed", contract });
  } catch (err) {
    console.error("Error signing contract:", err);
    res.status(500).json({ message: "Server error" });
  }
};

// Mark installment as paid (only buyer or seller)
exports.markPaymentPlanItemPaid = async (req, res) => {
  try {
    const { contractId, paymentIndex } = req.params;
    const contract = await Contract.findById(contractId);
    if (!contract)
      return res.status(404).json({ message: "Contract not found" });

    // تحقق إن اللي بيعدل طرف في العقد
    if (
      contract.buyer.toString() !== req.user.id &&
      contract.seller.toString() !== req.user.id
    ) {
      return res
        .status(403)
        .json({ message: "Not authorized to update payments" });
    }

    const idx = Number(paymentIndex);
    if (!contract.paymentPlan[idx]) {
      return res.status(400).json({ message: "Payment item not found" });
    }

    // buyer هو اللي بيدفع
    if (contract.buyer.toString() !== req.user.id) {
      return res
        .status(403)
        .json({ message: "Only the buyer can mark payments as paid" });
    }

    contract.paymentPlan[idx].status = "paid";
    await contract.save();

    res.json({ message: "Payment item marked as paid", contract });
  } catch (err) {
    res.status(500).json({ message: "Server error" });
  }
};
