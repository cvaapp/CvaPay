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

const MY_FEE = 0.015;

async function getMarketRate(from, to) {
  try {
    const r = await FLW.get(`/transfers/rates?amount=10000&source_currency=${from}&destination_currency=${to}`);
    if (r.data.data && r.data.data.rate) return r.data.data.rate;
    throw new Error('No rate');
  } catch (e) {
    try {
      const r2 = await axios.get(`https://open.er-api.com/v6/latest/${from}`);
      if (r2.data.rates[to]) return r2.data.rates[to];
    } catch (e2) {}
    throw new Error('Could not get live rate');
  }
}

async function calcReceive(amount, from, to) {
  const marketRate = await getMarketRate(from, to);
  const marketReceive = amount * marketRate;
  const youReceive = Math.floor(marketReceive * (1 - MY_FEE));
  const fee = Math.floor(marketReceive - youReceive);
  return { marketRate, marketReceive, youReceive, fee };
}

app.get('/api/rate', async (req, res) => {
  const { amount, from, to } = req.query;
  try {
    const d = await calcReceive(Number(amount), from, to);
    res.json({ send: Number(amount), from, to, youReceive: d.youReceive, fee: d.fee, rate: d.marketRate });
  } catch (e) {
    res.status(500).json({ error: 'Rate unavailable, try again.' });
  }
});

app.get('/api/banks', async (req, res) => {
  try {
    const r = await FLW.get('/v3/banks/NG');
    const list = r.data.data.map(b => ({ code: String(b.code), name: b.name }));
    if (list.length > 5) return res.json(list);
    throw new Error('short list');
  } catch (e) {
    res.json([
      { code: '044', name: 'Access Bank' },
      { code: '058', name: 'GTBank' },
      { code: '011', name: 'First Bank' },
      { code: '033', name: 'UBA' },
      { code: '057', name: 'Zenith Bank' },
      { code: '214', name: 'First City Monument Bank' },
      { code: '035', name: 'Wema Bank' },
      { code: '032', name: 'Union Bank' },
      { code: '070', name: 'Fidelity Bank' },
      { code: '221', name: 'Stanbic IBTC' },
      { code: '232', name: 'Sterling Bank' },
      { code: '101', name: 'Providus Bank' },
      { code: '305', name: 'OPay' },
      { code: '312', name: 'PalmPay' },
      { code: '50515', name: 'Moniepoint Microfinance Bank' },
      { code: '50211', name: 'Kuda Bank' }
    ]);
  }
});

app.post('/api/verify-account', async (req, res) => {
  const { account_number, account_bank } = req.body;
  try {
    const r = await FLW.post('/v3/accounts/resolve', { account_number: String(account_number), account_bank: String(account_bank) });
    if (r.data.data && r.data.data.account_name) {
      return res.json({ account_name: r.data.data.account_name, account_number: r.data.data.account_number });
    }
    return res.json({ error: 'manual', message: 'Type name manually' });
  } catch (e) {
    return res.json({ error: 'manual', message: 'Type name manually' });
  }
});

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
        await FLW.post('/transfers', {
          account_bank: v.meta.receiver_bank,
          account_number: v.meta.receiver_account,
          amount: calc.youReceive,
          currency: 'NGN',
          narration: 'CvaPay Exchange',
          reference: v.tx_ref,
          callback_url: 'https://cvapay.onrender.com/api/webhook'
        });
      }
    }
  } catch (e) { console.log('Webhook Error:', e.response?.data || e.message); }
  res.sendStatus(200);
});

app.listen(process.env.PORT || 3000, () => console.log('CvaPay running'));