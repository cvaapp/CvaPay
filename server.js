const express = require('express');
const cors = require('cors');
const path = require('path');
const axios = require('axios');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json());
// Serve frontend from public folder
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 10000;
const FLW_SECRET = process.env.FLUTTERWAVE_SECRET_KEY;
const CVAPAY_MTN_NUMBER = process.env.CVAPAY_MTN_NUMBER || "670000000";
const CVAPAY_MTN_NAME = process.env.CVAPAY_MTN_NAME || "CvaPay";
const RATE_XAF_TO_NGN = parseFloat(process.env.RATE_XAF_TO_NGN || "2.50");
const ADMIN_KEY = process.env.ADMIN_KEY || "cvapay123";

let orders = [];

app.get('/health', (req, res) => res.json({ ok: true }));
app.get('/rate', (req, res) => res.json({ from: "XAF", to: "NGN", rate: RATE_XAF_TO_NGN, fee_percent: 0 }));

app.post('/create-order', (req, res) => {
  const { senderName, senderPhone, receiverName, receiverAccount, receiverBankCode, amountXAF } = req.body;
  if (!amountXAF || !receiverAccount || !receiverBankCode) return res.status(400).json({ error: "Missing fields" });
  const amountNGN = Math.floor(amountXAF * RATE_XAF_TO_NGN);
  const order = {
    id: "CVA" + Date.now(),
    senderName, senderPhone, receiverName, receiverAccount, receiverBankCode,
    amountXAF: Number(amountXAF), amountNGN, rate: RATE_XAF_TO_NGN, fee: 0,
    status: "waiting_payment", createdAt: new Date().toISOString()
  };
  orders.push(order);
  res.json({ success: true, order, payInstructions: { mtnNumber: CVAPAY_MTN_NUMBER, mtnName: CVAPAY_MTN_NAME, amount: amountXAF, reference: order.id } });
});

app.post('/mark-sent', (req, res) => {
  const order = orders.find(o => o.id === req.body.orderId);
  if (!order) return res.status(404).json({ error: "Not found" });
  order.status = "waiting_confirm";
  res.json({ success: true, order });
});

app.post('/admin-confirm', async (req, res) => {
  if (req.body.adminKey !== ADMIN_KEY) return res.status(403).json({ error: "Wrong admin key" });
  const order = orders.find(o => o.id === req.body.orderId);
  if (!order) return res.status(404).json({ error: "Not found" });
  try {
    const r = await axios.post('https://api.flutterwave.com/v3/transfers', {
      account_bank: order.receiverBankCode, account_number: order.receiverAccount,
      amount: order.amountNGN, narration: `CvaPay ${order.id}`, currency: "NGN", reference: order.id, debit_currency: "NGN"
    }, { headers: { Authorization: `Bearer ${FLW_SECRET}` } });
    order.status = "payout_sent"; order.flw = r.data.data;
    res.json({ success: true, order });
  } catch (e) { res.status(500).json({ error: "Flutterwave failed", details: e.response?.data || e.message }); }
});

app.get('/orders', (req, res) => {
  if (req.query.adminKey !== ADMIN_KEY) return res.status(403).json({ error: "Wrong key" });
  res.json(orders.reverse());
});

app.get('/order/:id', (req, res) => {
  const order = orders.find(o => o.id === req.params.id);
  if (!order) return res.status(404).json({ error: "Not found" });
  res.json(order);
});

// For any other route, show the APP, not JSON
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => console.log(`CvaPay running on ${PORT}`));