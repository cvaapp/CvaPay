const express = require('express');
const cors = require('cors');
const axios = require('axios');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ===== FLUTTERWAVE - NGN ONLY =====
const FLW_SECRET = process.env.FLW_SECRET_KEY || process.env.FLUTTERWAVE_SECRET_KEY || '';
const FLW_PUBLIC = process.env.FLW_PUBLIC_KEY || process.env.FLUTTERWAVE_PUBLIC_KEY || '';
const FLW = axios.create({
  baseURL: 'https://api.flutterwave.com/v3',
  headers: { Authorization: 'Bearer ' + FLW_SECRET, 'Content-Type': 'application/json' }
});

// ===== FILE DB - Saves to disk, survives restart =====
const DB_FILE = path.join(__dirname, 'db.json');

let users = [];
let otps = {};
let tokens = {};
let txns = [];

function loadDB() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
      users = data.users || [];
      tokens = data.tokens || {};
      txns = data.txns || [];
      console.log('DB loaded:', users.length, 'users,', txns.length, 'txns');
    }
  } catch (e) {
    console.log('DB load failed, starting fresh:', e.message);
  }
}

function saveDB() {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify({ users, tokens, txns }, null, 2));
  } catch (e) {
    console.log('DB save failed:', e.message);
  }
}

loadDB();
globalThis._cvapayTxns = txns;

function auth(req, res, next) {
  const h = req.headers.authorization || '';
  const t = h.replace('Bearer ', '');
  if (!t || !tokens[t]) return res.status(401).json({ error: 'Login first' });
  req.user = tokens[t];
  next();
}

function genCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

// ===== AUTH =====
app.post('/api/auth/signup-request', (req, res) => {
  const { name, phone, email, password } = req.body;
  if (!name || !password) return res.json({ success: false, error: 'Fill name and password' });
  if (!phone && !email) return res.json({ success: false, error: 'Fill phone or email' });
  const id = (email || phone).toLowerCase();
  if (users.find(u => u.id === id)) return res.json({ success: false, error: 'Account already exists - Login' });
  const code = genCode();
  otps[id] = { name, phone, email: email || null, password, code, exp: Date.now() + 10 * 60 * 1000 };
  console.log('OTP for', id, code);
  return res.json({ success: true, code });
});

app.post('/api/auth/signup-verify', (req, res) => {
  const { identifier, code } = req.body;
  const id = (identifier || '').toLowerCase();
  const o = otps[id];
  if (!o || o.code !== String(code)) return res.json({ success: false, error: 'Wrong code' });
  const user = { id, name: o.name, phone: o.phone, email: o.email, password: o.password };
  users.push(user);
  delete otps[id];
  const token = crypto.randomBytes(24).toString('hex');
  tokens[token] = user;
  saveDB();
  return res.json({ success: true, token, user: { name: user.name, phone: user.phone, email: user.email } });
});

app.post('/api/auth/login', (req, res) => {
  const { identifier, password } = req.body;
  const id = (identifier || '').toLowerCase();
  const u = users.find(x => x.id === id || x.phone === identifier || x.email === id);
  if (!u || u.password !== password) return res.json({ success: false, error: 'Wrong login or password' });
  const token = crypto.randomBytes(24).toString('hex');
  tokens[token] = u;
  saveDB();
  return res.json({ success: true, token, user: { name: u.name, phone: u.phone, email: u.email } });
});

app.get('/api/auth/me', auth, (req, res) => {
  return res.json({ user: { name: req.user.name, phone: req.user.phone, email: req.user.email } });
});

// ===== RATE =====
app.get('/api/rate', async (req, res) => {
  try {
    const amount = Number(req.query.amount || 0);
    const from = req.query.from || 'XAF';
    const to = req.query.to || 'NGN';
    const r1 = await axios.get('https://open.er-api.com/v6/latest/XAF');
    const xafToUsd = r1.data.rates.USD || 0.0017;
    const r2 = await axios.get('https://open.er-api.com/v6/latest/USD');
    const usdToNgn = r2.data.rates.NGN || 1500;
    const xafToNgn = xafToUsd * usdToNgn;
    const rate = from === 'XAF' ? xafToNgn : 1 / xafToNgn;
    return res.json({ rate, youReceive: Math.round(amount * rate), fee: 0 });
  } catch (e) {
    const rate = 2.5;
    return res.json({ rate, youReceive: Math.round(Number(req.query.amount || 0) * rate), fee: 0 });
  }
});

// ===== PUBLIC KEY =====
app.get('/api/public-key', (req, res) => {
  return res.json({ public_key: FLW_PUBLIC });
});

// ===== VERIFY NIGERIA ACCOUNT =====
app.post('/api/verify-account', async (req, res) => {
  try {
    const account_number = String(req.body.account_number || '').trim();
    const account_bank = String(req.body.account_bank || '').trim();
    if (account_number.length !== 10) return res.json({ error: 'manual' });
    const r = await FLW.post('/accounts/resolve', { account_number, account_bank, country: 'NG' });
    if (r.data?.data?.account_name) return res.json({ account_name: r.data.data.account_name });
    return res.json({ error: 'manual' });
  } catch (e) {
    console.log('Verify failed:', e.response?.data || e.message);
    return res.json({ error: 'manual' });
  }
});

// ===== CREATE PAYMENT =====
app.post('/api/create-payment', auth, async (req, res) => {
  try {
    const amount = Number(req.body.amount || 0);
    const currency = req.body.currency || 'XAF';
    const to_currency = req.body.to_currency || (currency === 'XAF' ? 'NGN' : 'XAF');
    const receiver_bank = req.body.receiver_bank;
    const receiver_account = req.body.receiver_account;
    const receiver_name = req.body.receiver_name;
    if (!amount) return res.json({ success: false, error: 'Enter amount' });
    if (!receiver_account) return res.json({ success: false, error: 'Enter receiver account' });

    let rate = 2.5;
    try {
      const r1 = await axios.get('https://open.er-api.com/v6/latest/XAF');
      const r2 = await axios.get('https://open.er-api.com/v6/latest/USD');
      const xafToNgn = (r1.data.rates.USD || 0.0017) * (r2.data.rates.NGN || 1500);
      rate = currency === 'XAF' ? xafToNgn : 1 / xafToNgn;
    } catch (e) {}

    const youReceive = Math.round(amount * rate);
    const tx_ref = 'CVAPAY-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6).toUpperCase();

    const txn = {
      tx_ref, txRef: tx_ref,
      userId: req.user.id,
      amount, currency, to_currency,
      receiver_bank, receiver_account, receiver_name,
      youReceive, rate,
      status: 'pending',
      payout_status: 'pending',
      createdAt: new Date().toISOString()
    };
    txns.push(txn);
    saveDB();
    console.log('Order created:', tx_ref);
    return res.json({ success: true, tx_ref, youReceive, rate });
  } catch (e) {
    console.log('Create payment FAILED:', e.message);
    return res.json({ success: false, error: 'Server error: ' + e.message });
  }
});

// ===== MTN MoMo - XAF =====
// SANDBOX = EUR, LIVE = XAF
const MTN_BASE = process.env.MTN_ENV === 'live'
  ? 'https://proxy.momoapi.mtn.com'
  : 'https://sandbox.momodeveloper.mtn.com';

const MTN_TARGET = process.env.MTN_ENV === 'live' ? 'mtncameroon' : 'sandbox';
const MTN_CURR = process.env.MTN_ENV === 'live' ? 'XAF' : 'EUR';

async function mtnToken() {
  const r = await axios.post(MTN_BASE + '/collection/token/', null, {
    auth: { username: process.env.MTN_API_USER, password: process.env.MTN_API_KEY },
    headers: { 'Ocp-Apim-Subscription-Key': process.env.MTN_SUB_KEY }
  });
  return r.data.access_token;
}

async function mtnDisbToken() {
  const r = await axios.post(MTN_BASE + '/disbursement/token/', null, {
    auth: { username: process.env.MTN_API_USER, password: process.env.MTN_API_KEY },
    headers: { 'Ocp-Apim-Subscription-Key': process.env.MTN_SUB_KEY_DISB }
  });
  return r.data.access_token;
}

function cleanPhone(p) {
  let c = String(p || '').replace(/\D/g, '');
  if (c.startsWith('0')) c = '237' + c.slice(1);
  if (c.length === 9) c = '237' + c;
  return c;
}

// ===== AUTO PAYOUT NGN via Flutterwave =====
async function autoPayoutNGN(t) {
  if (!t || t.payout_status !== 'pending') return;
  if (t.to_currency !== 'NGN') return;
  try {
    console.log('Auto NGN payout for', t.tx_ref, '->', t.youReceive);
    const p = await FLW.post('/transfers', {
      account_bank: t.receiver_bank,
      account_number: t.receiver_account,
      amount: t.youReceive,
      narration: 'CvaPay ' + t.tx_ref,
      currency: 'NGN',
      reference: t.tx_ref,
      callback_url: 'https://cvapay.online',
      debit_currency: 'NGN'
    });
    console.log('NGN Payout result:', p.data);
    t.payout_status = p.data?.status || 'initiated';
    if (p.data?.status === 'success') t.status = 'completed';
    else t.payout_status = 'initiated - check Flutterwave dashboard';
    saveDB();
  } catch (pe) {
    console.log('Auto NGN payout failed:', pe.response?.data || pe.message);
    t.payout_status = 'manual - pay from Flutterwave dashboard: ' + (pe.response?.data?.message || pe.message);
    saveDB();
  }
}

// ===== MTN COLLECT - XAF -> NGN =====
app.post('/api/mtn-collect', auth, async (req, res) => {
  try {
    const { amount, phone, tx_ref } = req.body;
    const clean = cleanPhone(phone);
    const token = await mtnToken();
    const refId = crypto.randomUUID();
    await axios.post(MTN_BASE + '/collection/v1_0/requesttopay', {
      amount: String(Math.round(amount)),
      currency: MTN_CURR,
      externalId: tx_ref || refId,
      payer: { partyIdType: 'MSISDN', partyId: clean },
      payerMessage: 'CvaPay XAF to NGN',
      payeeNote: 'CvaPay'
    }, {
      headers: {
        Authorization: 'Bearer ' + token,
        'X-Reference-Id': refId,
        'X-Target-Environment': MTN_TARGET,
        'Ocp-Apim-Subscription-Key': process.env.MTN_SUB_KEY,
        'Content-Type': 'application/json'
      }
    });
    const t = txns.find(x => x.tx_ref === tx_ref);
    if (t) { t.mtn_ref = refId; t.status = 'awaiting_momo'; saveDB(); }
    return res.json({ success: true, refId });
  } catch (e) {
    console.log('MTN Collect FAILED:', e.response?.data || e.message);
    return res.json({ success: false, error: 'MTN: ' + JSON.stringify(e.response?.data || e.message) });
  }
});

// ===== MTN STATUS - triggers auto NGN payout =====
app.get('/api/mtn-status/:refId', auth, async (req, res) => {
  try {
    const token = await mtnToken();
    const r = await axios.get(MTN_BASE + '/collection/v1_0/requesttopay/' + req.params.refId, {
      headers: {
        Authorization: 'Bearer ' + token,
        'X-Target-Environment': MTN_TARGET,
        'Ocp-Apim-Subscription-Key': process.env.MTN_SUB_KEY
      }
    });
    const s = r.data?.status;
    const t = txns.find(x => x.mtn_ref === req.params.refId);
    if (t && s === 'SUCCESSFUL') {
      t.status = 'paid';
      saveDB();
      await autoPayoutNGN(t);
    }
    if (t && s === 'FAILED') { t.status = 'failed'; saveDB(); }
    return res.json({ status: s, payout_status: t?.payout_status || '' });
  } catch (e) {
    return res.json({ status: 'PENDING' });
  }
});

// ===== MTN PAYOUT - NGN -> XAF =====
app.post('/api/mtn-payout', auth, async (req, res) => {
  try {
    const { amount, phone, tx_ref } = req.body;
    const clean = cleanPhone(phone);
    const token = await mtnDisbToken();
    const refId = crypto.randomUUID();
    await axios.post(MTN_BASE + '/disbursement/v1_0/transfer', {
      amount: String(Math.round(amount)),
      currency: MTN_CURR,
      externalId: tx_ref || refId,
      payee: { partyIdType: 'MSISDN', partyId: clean },
      payerMessage: 'CvaPay NGN to XAF',
      payeeNote: 'CvaPay'
    }, {
      headers: {
        Authorization: 'Bearer ' + token,
        'X-Reference-Id': refId,
        'X-Target-Environment': MTN_TARGET,
        'Ocp-Apim-Subscription-Key': process.env.MTN_SUB_KEY_DISB,
        'Content-Type': 'application/json'
      }
    });
    return res.json({ success: true, refId });
  } catch (e) {
    console.log('MTN Payout FAILED:', e.response?.data || e.message);
    return res.json({ success: false, error: 'MTN Payout: ' + JSON.stringify(e.response?.data || e.message) });
  }
});

// ===== CHECK STATUS - Flutterwave NGN collect =====
app.get('/api/check-status/:tx_ref', auth, async (req, res) => {
  const t = txns.find(x => x.tx_ref === req.params.tx_ref || x.txRef === req.params.tx_ref);
  if (!t) return res.json({ status: 'pending' });
  if (t.status === 'completed') return res.json(t);
  try {
    if (FLW_SECRET) {
      const v = await FLW.get('/transactions/verify_by_reference?tx_ref=' + t.tx_ref);
      const d = v.data?.data;
      if (d && d.status === 'successful' && Number(d.amount) >= Number(t.amount)) {
        t.status = 'paid';
        console.log('Paid:', t.tx_ref);
        saveDB();
        if (t.to_currency === 'NGN') {
          await autoPayoutNGN(t);
        } else if (t.to_currency === 'XAF') {
          try {
            const token = await mtnDisbToken();
            const refId = crypto.randomUUID();
            await axios.post(MTN_BASE + '/disbursement/v1_0/transfer', {
              amount: String(Math.round(t.youReceive)),
              currency: MTN_CURR,
              externalId: t.tx_ref,
              payee: { partyIdType: 'MSISDN', partyId: cleanPhone(t.receiver_account) },
              payerMessage: 'CvaPay NGN to XAF',
              payeeNote: 'CvaPay'
            }, {
              headers: {
                Authorization: 'Bearer ' + token,
                'X-Reference-Id': refId,
                'X-Target-Environment': MTN_TARGET,
                'Ocp-Apim-Subscription-Key': process.env.MTN_SUB_KEY_DISB,
                'Content-Type': 'application/json'
              }
            });
            t.payout_status = 'mtn_payout_sent';
            t.status = 'completed';
            saveDB();
          } catch (pe) {
            t.payout_status = 'manual XAF payout';
            saveDB();
          }
        }
      }
    }
  } catch (e) {}
  return res.json(t);
});

// ===== MY TRANSACTIONS =====
app.get('/api/my-transactions', auth, (req, res) => {
  return res.json(txns.filter(x => x.userId === req.user.id).reverse());
});

// ===== WEBHOOK =====
app.post('/api/webhook', async (req, res) => {
  try {
    const tx_ref = req.body?.data?.tx_ref || req.body?.tx_ref;
    const t = txns.find(x => x.tx_ref === tx_ref);
    if (t && req.body?.data?.status === 'successful') {
      t.status = 'paid';
      saveDB();
      if (t.to_currency === 'NGN') await autoPayoutNGN(t);
    }
    return res.json({ ok: true });
  } catch (e) {
    return res.json({ ok: true });
  }
});

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const PORT = process.env.PORT || 10000;
app.listen(PORT, () => console.log('CvaPay live on ' + PORT));