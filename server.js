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

// CvaPay fee = 1.5%
const MY_FEE = 0.015;

// Get LIVE market rate - Flutterwave first, backup live API second
async function getMarketRate(from, to) {
  try {
    const r = await FLW.get(`/transfers/rates?amount=10000&source_currency=${from}&destination_currency=${to}`);
    if (r.data.data && r.data.data.rate) return r.data.data.rate;
    throw new Error('No rate from Flutterwave');
  } catch (e) {
    // Backup: live open exchange rate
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

// 1. RATE
app.get('/api/rate', async (req, res) => {
  const { amount, from, to } = req.query;
  try {
    const d = await calcReceive(Number(amount), from, to);
    res.json({ send: Number(amount), from, to, youReceive: d.youReceive, fee: d.fee, rate: d.marketRate });
  } catch (e) {
    res.status(500).json({ error: 'Rate unavailable, try again. ' + e.message });
  }
});

// 2. BANKS LIST
app.get('/api/banks', async (req, res) => {
  try {
    const r = await FLW.get('/v3/banks/NG');
    res.json(r.data.data.map(b => ({ code: b.code, name: b.name })));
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
      { code: '999', name: 'OPay' },
      { code: '999', name: 'Moniepoint' }
    ]);
  }
});

// 3. VERIFY ACCOUNT NUMBER -> REAL NAME
app.post('/api/verify-account', async (req, res) => {
  const { account_number, account_bank } = req.body;
  try {
    const r = await FLW.post('/v3/accounts/resolve', { account_number, account_bank });
    res.json({ account_name: r.data.data.account_name, account_number: r.data.data.account_number });
  } catch (e) {
    res.status(400).json({ error: 'Could not verify account. Check number & bank.' });
  }
});

// 4. CREATE PAYMENT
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

// 5. AUTO-PAYOUT WEBHOOK
app.post('/api/webhook', async (req, res) => {
  try {
    const data = req.body.data;
    if (data && data.status === 'successful') {
      const verify = await FLW.get(`/transactions/${data.id}/verify`);
      const v = verify.data.data;
      console.log('CvaPay Verified:', v.tx_ref, v.amount, v.currency);

      const to_currency = v.meta?.to_currency || 'NGN';
      const calc = await calcReceive(v.amount, v.currency, to_currency);

      if (to_currency === 'NGN') {
        const payout = await FLW.post('/transfers', {
          account_bank: v.meta.receiver_bank,
          account_number: v.meta.receiver_account,
          amount: calc.youReceive,
          currency: 'NGN',
          narration: 'CvaPay Exchange',
          reference: v.tx_ref,
          callback_url: 'https://cvapay.onrender.com/api/webhook'
        });
        console.log('CvaPay Payout Sent:', payout.data.data?.reference, calc.youReceive);
      } else {
        console.log('CvaPay Manual Payout Needed for XAF:', v.tx_ref, calc.youReceive);
      }
    }
  } catch (e) { console.log('Webhook Error:', e.response?.data || e.message); }
  res.sendStatus(200);
});

app.listen(process.env.PORT || 3000, () => console.log('CvaPay running'));