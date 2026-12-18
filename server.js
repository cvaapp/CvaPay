const express = require('express');
const axios = require('axios');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const fs = require('fs');
require('dotenv').config();

const app = express();
app.use(express.json());
app.use(express.static('public'));

const FLW = axios.create({ baseURL: 'https://api.flutterwave.com/v3', headers: { Authorization: `Bearer ${process.env.FLW_SECRET_KEY}` } });
const JWT_SECRET = process.env.JWT_SECRET || 'cvapay-secret-change-this';
const MY_FEE = 0;

function readDB(file, def){ try{ if(!fs.existsSync(file)) return def; return JSON.parse(fs.readFileSync(file)); }catch(e){ return def; } }
function writeDB(file, data){ fs.writeFileSync(file, JSON.stringify(data, null, 2)); }
const getUsers = () => readDB('users.json', []);
const saveUsers = (u) => writeDB('users.json', u);
const getTxns = () => readDB('transactions.json', []);
const saveTxns = (t) => writeDB('transactions.json', t);

// --- Email OTP via Resend ---
async function sendEmailOTP(email, code){
  try{
    await axios.post('https://api.resend.com/emails', {
      from: 'CvaPay <onboarding@resend.dev>',
      to: [email],
      subject: 'CvaPay Verification Code',
      text: `Your CvaPay code is: ${code}. It expires in 10 minutes.`
    }, { headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' } });
    console.log('OTP email sent to', email);
    return true;
  }catch(e){
    console.log('Email OTP failed:', e.response?.data || e.message, 'CODE FOR TESTING:', code);
    return false;
  }
}
async function sendSmsOTP(phone, code){
  console.log('SMS OTP TEST CODE for', phone, ':', code);
  return false;
}
function genCode(){ return Math.floor(100000 + Math.random()*900000).toString(); }

async function getMarketRate(from, to){
  try{
    const r = await FLW.get(`/transfers/rates?amount=10000&source_currency=${from}&destination_currency=${to}`);
    if(r.data.data && r.data.data.rate) return r.data.data.rate;
    throw new Error('no rate');
  }catch(e){
    const r2 = await axios.get(`https://open.er-api.com/v6/latest/${from}`);
    return r2.data.rates[to];
  }
}

let otps = {};

app.post('/api/auth/signup-request', async (req,res)=>{
  const { name, phone, email, password } = req.body;
  if(!name || !password) return res.status(400).json({error:'Name and password required'});
  if(!phone && !email) return res.status(400).json({error:'Phone or Email required'});
  const identifier = email || phone;
  const users = getUsers();
  if(users.find(u=> (email && u.email===email) || (phone && u.phone===phone))) return res.status(400).json({error:'User already exists, please login'});
  const code = genCode();
  const passwordHash = await bcrypt.hash(password, 10);
  otps[identifier] = { code, name, phone, email, passwordHash, expires: Date.now()+10*60*1000 };
  if(email) await sendEmailOTP(email, code);
  else await sendSmsOTP(phone, code);
  console.log('OTP for', identifier, 'is', code);
  res.json({ success:true, message:'OTP sent to '+(email ? 'email' : 'phone') });
});

app.post('/api/auth/signup-verify', async (req,res)=>{
  const { identifier, code } = req.body;
  const o = otps[identifier];
  if(!o || o.code !== String(code) || Date.now() > o.expires) return res.status(400).json({error:'Invalid or expired code'});
  const users = getUsers();
  const newUser = { id: Date.now().toString(), name: o.name, phone: o.phone || null, email: o.email || null, passwordHash: o.passwordHash, createdAt: new Date().toISOString(), verified: true };
  users.push(newUser);
  saveUsers(users);
  delete otps[identifier];
  const token = jwt.sign({ id: newUser.id, name: newUser.name, phone: newUser.phone, email: newUser.email }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ success:true, token, user: { id: newUser.id, name: newUser.name, phone: newUser.phone, email: newUser.email } });
});

app.post('/api/auth/login', async (req,res)=>{
  const { identifier, password } = req.body;
  const users = getUsers();
  const user = users.find(u=> u.email===identifier || u.phone===identifier);
  if(!user) return res.status(400).json({error:'User not found, please signup'});
  const ok = await bcrypt.compare(password, user.passwordHash);
  if(!ok) return res.status(400).json({error:'Wrong password'});
  const token = jwt.sign({ id: user.id, name: user.name, phone: user.phone, email: user.email }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ success:true, token, user: { id: user.id, name: user.name, phone: user.phone, email: user.email } });
});

function auth(req,res,next){
  const token = (req.headers.authorization || '').replace('Bearer ','');
  if(!token) return res.status(401).json({error:'Please login'});
  try{ req.user = jwt.verify(token, JWT_SECRET); next(); }catch(e){ return res.status(401).json({error:'Session expired, login again'}); }
}
app.get('/api/auth/me', auth, (req,res)=>{ res.json({ user: req.user }); });

app.get('/api/rate', async (req,res)=>{
  try{
    const amount = Number(req.query.amount);
    const rate = await getMarketRate(req.query.from, req.query.to);
    const youReceive = Math.floor(amount * rate * (1 - MY_FEE));
    res.json({ send: amount, from: req.query.from, to: req.query.to, youReceive, fee: 0, rate });
  }catch(e){ res.status(500).json({error:'Rate unavailable'}); }
});

app.post('/api/verify-account', async (req,res)=>{
  try{
    const r = await FLW.post('/v3/accounts/resolve', { account_number: String(req.body.account_number), account_bank: String(req.body.account_bank) });
    if(r.data.data && r.data.data.account_name) return res.json({ account_name: r.data.data.account_name });
    return res.json({ error:'manual' });
  }catch(e){ return res.json({ error:'manual' }); }
});

app.post('/api/create-payment', auth, async (req,res)=>{
  const { amount, currency, to_currency, receiver_bank, receiver_account, receiver_name } = req.body;
  const tx_ref = `CVAPAY-${Date.now()}-${req.user.id.slice(-4)}`;
  try{
    const r = await FLW.post('/payments', {
      tx_ref, amount, currency,
      payment_options: currency==='XAF' ? 'mobilemoneyfranco' : 'card,banktransfer,ussd',
      redirect_url: 'https://cvapay.onrender.com',
      customer: { email: req.user.email || 'user@cvapay.com', name: req.user.name, phonenumber: req.user.phone || '' },
      customizations: { title: 'CvaPay', description: `CvaPay - ${amount} ${currency} to ${to_currency}` },
      meta: { to_currency, receiver_bank, receiver_account, receiver_name, user_id: req.user.id, user_name: req.user.name }
    });
    const txns = getTxns();
    txns.unshift({ tx_ref, user_id: req.user.id, user_name: req.user.name, amount, currency, to_currency, receiver_bank, receiver_account, receiver_name, status: 'pending', createdAt: new Date().toISOString(), flutterwave_link: r.data.data.link });
    saveTxns(txns);
    res.json({ tx_ref, link: r.data.data.link });
  }catch(e){ res.status(500).json({ error: e.response?.data || e.message }); }
});

app.get('/api/my-transactions', auth, (req,res)=>{
  const txns = getTxns().filter(t=> t.user_id === req.user.id);
  res.json(txns);
});

app.post('/api/webhook', async (req,res)=>{
  try{
    const data = req.body.data;
    if(data && data.status === 'successful'){
      const verify = await FLW.get(`/transactions/${data.id}/verify`);
      const v = verify.data.data;
      const txns = getTxns();
      const txn = txns.find(t=> t.tx_ref === v.tx_ref);
      const to_currency = v.meta?.to_currency || txn?.to_currency || 'NGN';
      const rate = await getMarketRate(v.currency, to_currency);
      const youReceive = Math.floor(v.amount * rate * (1 - MY_FEE));
      if(txn){ txn.status = 'paid'; txn.youReceive = youReceive; txn.rate = rate; txn.paidAt = new Date().toISOString(); }
      if(to_currency === 'NGN'){
        try{
          const payout = await FLW.post('/transfers', {
            account_bank: v.meta.receiver_bank || txn.receiver_bank,
            account_number: v.meta.receiver_account || txn.receiver_account,
            amount: youReceive,
            currency: 'NGN',
            narration: 'CvaPay Exchange - ' + (v.meta.receiver_name || ''),
            reference: v.tx_ref,
            callback_url: 'https://cvapay.onrender.com/api/webhook'
          });
          if(txn){ txn.payout_status = 'sent'; txn.payout_ref = payout.data.data?.reference || v.tx_ref; txn.status = 'completed'; }
        }catch(payoutErr){
          if(txn){ txn.payout_status = 'failed'; txn.payout_error = payoutErr.response?.data || payoutErr.message; }
        }
      }
      if(txn) saveTxns(txns);
    }
  }catch(e){ console.log('Webhook Error:', e.response?.data || e.message); }
  res.sendStatus(200);
});

app.listen(process.env.PORT || 3000, ()=> console.log('CvaPay V2 running - 0% fee - Resend OTP'));