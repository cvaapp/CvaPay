const express = require('express');
const cors = require('cors');
const axios = require('axios');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 10000;

// --- CONFIG FROM RENDER ENV ---
const FLW_SECRET = process.env.FLUTTERWAVE_SECRET_KEY;
const CVAPAY_MTN_NUMBER = process.env.CVAPAY_MTN_NUMBER || "670000000"; // Your MTN number to receive XAF
const CVAPAY_MTN_NAME = process.env.CVAPAY_MTN_NAME || "CvaPay";
const RATE_XAF_TO_NGN = parseFloat(process.env.RATE_XAF_TO_NGN || "2.50"); // 1 XAF = 2.50 NGN - change in Render
const ADMIN_KEY = process.env.ADMIN_KEY || "cvapay123";

// In-memory orders - use DB later, for now simple
let orders = [];

// --- 1. HEALTH CHECK ---
app.get('/', (req, res) => {
  res.json({ status: "CvaPay Live", mtn: "REMOVED", mode: "Manual XAF + Flutterwave NGN" });
});

app.get('/health', (req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

// --- 2. GET RATE ---
app.get('/rate', (req, res) => {
  res.json({
    from: "XAF",
    to: "NGN",
    rate: RATE_XAF_TO_NGN,
    fee_percent: 0,
    fee_note: "0% Fee Promo - Get Large Customers First"
  });
});

// --- 3. CREATE ORDER - USER WANTS TO SEND XAF -> NGN ---
app.post('/create-order', (req, res) => {
  const { senderName, senderPhone, receiverName, receiverBank, receiverAccount, receiverBankCode, amountXAF } = req.body;

  if (!amountXAF || !receiverAccount || !receiverBankCode) {
    return res.status(400).json({ error: "Missing amountXAF, receiverAccount or receiverBankCode" });
  }

  const amountNGN = Math.floor(amountXAF * RATE_XAF_TO_NGN);
  const orderId = "CVA" + Date.now();

  const order = {
    id: orderId,
    senderName, senderPhone,
    receiverName, receiverBank, receiverAccount, receiverBankCode,
    amountXAF: Number(amountXAF),
    amountNGN,
    rate: RATE_XAF_TO_NGN,
    fee: 0,
    status: "waiting_payment", // waiting_payment -> paid -> payout_sent -> completed
    createdAt: new Date().toISOString()
  };

  orders.push(order);

  // Tell user where to send XAF manually
  res.json({
    success: true,
    order,
    payInstructions: {
      message: `Send ${amountXAF} FCFA to CvaPay MTN`,
      mtnNumber: CVAPAY_MTN_NUMBER,
      mtnName: CVAPAY_MTN_NAME,
      amount: amountXAF,
      reference: orderId,
      note: `Use reference ${orderId} in MoMo message. Then tap "I Have Sent" in app.`
    }
  });
});

// --- 4. USER SAYS "I HAVE SENT" ---
app.post('/mark-sent', (req, res) => {
  const { orderId } = req.body;
  const order = orders.find(o => o.id === orderId);
  if (!order) return res.status(404).json({ error: "Order not found" });
  order.status = "waiting_confirm";
  res.json({ success: true, order, message: "We will confirm your MTN payment in 2 mins" });
});

// --- 5. ADMIN CONFIRMS XAF RECEIVED -> AUTO PAYOUT NGN VIA FLUTTERWAVE ---
app.post('/admin-confirm', async (req, res) => {
  const { orderId, adminKey } = req.body;
  if (adminKey !== ADMIN_KEY) return res.status(403).json({ error: "Wrong admin key" });

  const order = orders.find(o => o.id === orderId);
  if (!order) return res.status(404).json({ error: "Order not found" });
  if (order.status === "completed" || order.status === "payout_sent") {
    return res.json({ success: true, message: "Already paid", order });
  }

  try {
    // Flutterwave Transfer - NGN to Nigerian Bank
    const response = await axios.post(
      'https://api.flutterwave.com/v3/transfers',
      {
        account_bank: order.receiverBankCode, // e.g. 044 for Access, 058 for GTB
        account_number: order.receiverAccount,
        amount: order.amountNGN,
        narration: `CvaPay ${order.id} from ${order.senderName}`,
        currency: "NGN",
        reference: order.id,
        callback_url: "https://api.flutterwave.com",
        debit_currency: "NGN"
      },
      {
        headers: { Authorization: `Bearer ${FLW_SECRET}` }
      }
    );

    order.status = "payout_sent";
    order.flutterwaveRef = response.data.data?.id;
    order.flutterwaveData = response.data.data;

    res.json({ success: true, order, flutterwave: response.data });

  } catch (err) {
    console.error("Flutterwave payout failed:", err.response?.data || err.message);
    res.status(500).json({
      error: "Flutterwave payout failed",
      details: err.response?.data || err.message,
      order
    });
  }
});

// --- 6. LIST ORDERS FOR ADMIN ---
app.get('/orders', (req, res) => {
  const { adminKey } = req.query;
  if (adminKey !== ADMIN_KEY) return res.status(403).json({ error: "Wrong admin key" });
  res.json(orders.reverse());
});

// --- 7. GET ONE ORDER ---
app.get('/order/:id', (req, res) => {
  const order = orders.find(o => o.id === req.params.id);
  if (!order) return res.status(404).json({ error: "Not found" });
  res.json(order);
});

app.listen(PORT, () => {
  console.log(`CvaPay Server running on port ${PORT} - NO MTN - Manual + Flutterwave`);
});