const express = require('express');
const axios = require('axios');
require('dotenv').config();
const app = express();
app.use(express.json());
app.use(express.static('public'));

const FLW = axios.create({
  baseURL: 'https://api.flutterwave.com/v3',
  headers: { Authorization: `Bearer ${process.env.FLW_SECRET_KEY}` }
});

const MY_FEE = 0.025; // CvaPay fee 2.5%

// RATE: GET /api/rate?amount=50000&from=XAF&to=NGN
app.get('/api/rate', async (req, res) => {
  const { amount, from, to } = req.query;
  try {
    const r = await FLW.get(`/transfers/rates?amount=${amount}&source_currency=${from}&destination_currency=${to}`);
    const marketRate = r.data.data.rate;
    const marketReceive = amount * marketRate;
    const youReceive = Math.floor(marketReceive * (1 - MY_FEE));
    res.json({ send: Number(amount), from, to, youReceive, fee: marketReceive - youReceive, rate: marketRate });
  } catch(e) {
    const manualRate = from === 'XAF' ? 2.5 : 0.40;
    const marketReceive = amount * manualRate;
    const youReceive = Math.floor(marketReceive * (1 - MY_FEE));
    res.json({ send: Number(amount), from, to, youReceive, fee: marketReceive - youReceive, rate: manualRate, note: 'CvaPay manual rate' });
  }
});

// PAY: POST /api/create-payment
app.post('/api/create-payment', async (req, res) => {
  const { amount, currency, name, email, phone, to_currency, receiver_bank, receiver_account, receiver_name } = req.body;
  const tx_ref = `CVAPAY-${Date.now()}`;
  try {
    const r = await FLW.post('/payments', {
      tx_ref, amount, currency,
      payment_options: currency === 'XAF' ? 'mobilemoneyfranco' : 'card,banktransfer,ussd',
redirect_url: 'https://cvapay.onrender.com',
      customer: { email, name, phonenumber: phone },
      customizations: { title: 'CvaPay', description: `CvaPay - ${amount} ${currency} to ${to_currency}` },
      meta: { to_currency, receiver_bank, receiver_account, receiver_name, phone }
    });
    res.json({ tx_ref, link: r.data.data.link });
  } catch(e) { res.status(500).json({ error: e.response?.data || e.message }); }
});

// WEBHOOK
app.post('/api/webhook', async (req, res) => {
  console.log('CvaPay Webhook:', req.body.data?.tx_ref, req.body.data?.status);
  res.sendStatus(200);
});

app.listen(process.env.PORT || 3000, () => console.log('CvaPay running'));