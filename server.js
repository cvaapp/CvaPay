const express = require('express');
const axios = require('axios');
require('dotenv').config();
const app = express();
app.use(express.json());
app.use(express.static('public'));
const FLW = axios.create({ baseURL: 'https://api.flutterwave.com/v3', headers: { Authorization: `Bearer ${process.env.FLW_SECRET_KEY}` } });
const MY_FEE = 0.015;
async function getMarketRate(from, to) {
  try {
    const r = await FLW.get(`/transfers/rates?amount=10000&source_currency=${from}&destination_currency=${to}`);
    if (r.data.data && r.data.data.rate) return r.data.data.rate;
    throw new Error('No rate');
  } catch (e) {
    const r2 = await axios.get(`https://open.er-api.com/v6/latest/${from}`);
    return r2.data.rates[to];
  }
}
async function calcReceive(amount, from, to) {
  const marketRate = await getMarketRate(from, to);
  const marketReceive = amount * marketRate;
  const youReceive = Math.floor(marketReceive * (1 - MY_FEE));
  return { marketRate, youReceive, fee: Math.floor(marketReceive - youReceive) };
}
app.get('/api/rate', async (req, res) => {
  try { const d = await calcReceive(Number(req.query.amount), req.query.from, req.query.to); res.json({ send: Number(req.query.amount), from: req.query.from, to: req.query.to, youReceive: d.youReceive, fee: d.fee, rate: d.marketRate }); }
  catch (e) { res.status(500).json({ error: 'Rate unavailable' }); }
});
app.get('/api/banks', async (req, res) => { res.json([]); });
app.post('/api/verify-account', async (req, res) => {
  try {
    const r = await FLW.post('/v3/accounts/resolve', { account_number: String(req.body.account_number), account_bank: String(req.body.account_bank) });
    if (r.data.data && r.data.data.account_name) return res.json({ account_name: r.data.data.account_name });
    return res.json({ error: 'manual' });
  } catch (e) { return res.json({ error: 'manual' }); }
});
app.post('/api/create-payment', async (req, res) => {
  const { amount, currency, name, email, phone, to_currency, receiver_bank, receiver_account, receiver_name } = req.body;
  const tx_ref = `CVAPAY-${Date.now()}`;
  try {
    const r = await FLW.post('/payments', { tx_ref, amount, currency, payment_options: currency === 'XAF' ? 'mobilemoneyfranco' : 'card,banktransfer,ussd', redirect_url: 'https://cvapay.onrender.com', customer: { email, name, phonenumber: phone }, customizations: { title: 'CvaPay', description: `CvaPay - ${amount} ${currency} to ${to_currency}` }, meta: { to_currency, receiver_bank, receiver_account, receiver_name, phone } });
    res.json({ tx_ref, link: r.data.data.link });
  } catch (e) { res.status(500).json({ error: e.response?.data || e.message }); }
});
app.post('/api/webhook', async (req, res) => {
  try {
    const data = req.body.data;
    if (data && data.status === 'successful') {
      const verify = await FLW.get(`/transactions/${data.id}/verify`);
      const v = verify.data.data;
      const to_currency = v.meta?.to_currency || 'NGN';
      const calc = await calcReceive(v.amount, v.currency, to_currency);
      if (to_currency === 'NGN') {
        await FLW.post('/transfers', { account_bank: v.meta.receiver_bank, account_number: v.meta.receiver_account, amount: calc.youReceive, currency: 'NGN', narration: 'CvaPay Exchange', reference: v.tx_ref });
      }
    }
  } catch (e) { console.log(e.message); }
  res.sendStatus(200);
});
app.listen(process.env.PORT || 3000, () => console.log('CvaPay running'));