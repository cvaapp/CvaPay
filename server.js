const express = require('express');
const cors = require('cors');
const path = require('path');
const axios = require('axios');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 10000;
const FLW_SECRET = process.env.FLUTTERWAVE_SECRET_KEY;
const FALLBACK_RATE = parseFloat(process.env.RATE_XAF_TO_NGN || "2.28");
const MARGIN_NGN = parseFloat(process.env.MARGIN_NGN || "0");
// ===== ADMIN SECURITY - PRIVATE =====
// Set this in Render -> Environment: ADMIN_PASSWORD = Ycele2001#
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "Ycele2001#";
const CALLMEBOT_APIKEY = process.env.CALLMEBOT_APIKEY || "";
const ADMIN_WHATSAPP = process.env.ADMIN_WHATSAPP || "237681548365";
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID || "";

function requireAdmin(req,res,next){
  const pwd = req.headers['x-admin-password'] || req.body?.adminPassword || req.body?.adminKey;
  if(pwd === ADMIN_PASSWORD) return next();
  return res.status(401).json({error:"Unauthorized - Admin only"});
}

// Block old public admin completely - BEFORE static
app.get('/admin.html', (req,res)=> res.status(404).send('Not found'));
app.get('/admin', (req,res)=> res.status(404).send('Not found'));

// Only serve secret admin page - APIs inside are still password-protected
// If you want it even more hidden, this file must be named admin-cva-7821.html in public/
app.use(express.static(path.join(__dirname, 'public')));

let orders = [];
let users = [];
let otps = {};

// ===== LIVE RATE - CBN =====
let liveRate = FALLBACK_RATE;
let liveRateUpdatedAt = null;
let liveRateSource = "fallback-2.28";
let cbnUsdNgn = null;
let usdXaf = null;

async function fetchLiveRate(){
  try{
    let usdNgn = null;
    try{
      const rCbn = await axios.get('https://api.monierate.com/v1/rates?currency=USD&source=cbn', {timeout: 8000});
      const d = rCbn.data?.data?.USD || rCbn.data?.USD || rCbn.data;
      const buy = d?.buy || d?.sell || d?.rate;
      if(buy && buy > 1000 && buy < 2000) usdNgn = parseFloat(buy);
    }catch(e){ console.log('[MONIERATE FAILED]', e.message); }
    if(!usdNgn){
      const rUsd = await axios.get('https://open.er-api.com/v6/latest/USD', {timeout: 8000});
      usdNgn = rUsd.data?.rates?.NGN;
    }
    const rXaf = await axios.get('https://open.er-api.com/v6/latest/USD', {timeout: 8000});
    const xafPerUsd = rXaf.data?.rates?.XAF;
    if(!usdNgn || !xafPerUsd) throw new Error('Missing USD rates');
    cbnUsdNgn = usdNgn; usdXaf = xafPerUsd;
    liveRate = parseFloat(((usdNgn / xafPerUsd) - MARGIN_NGN).toFixed(4));
    liveRateUpdatedAt = new Date().toISOString();
    liveRateSource = "cbn-cross-USD/NGN-div-USD/XAF";
    console.log(`[LIVE RATE ✅] USD/NGN=${usdNgn} / USD/XAF=${xafPerUsd} = ${liveRate}`);
  }catch(e){ console.log('[RATE FAILED - keeping last]', e.message, 'Current:', liveRate); }
  return liveRate;
}
async function getCurrentRate(){ return liveRate; }
fetchLiveRate();
setInterval(fetchLiveRate, 120000);

// ===== ADMIN ALERTS - TELEGRAM + WHATSAPP =====
async function sendWhatsApp(msg){
  try{
    if(TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID){
      await axios.post(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {chat_id: TELEGRAM_CHAT_ID, text: msg}, {timeout: 8000});
      console.log('[TELEGRAM SENT ✅]');
    }
  }catch(e){ console.log('[TELEGRAM FAILED]', e.response?.data || e.message); }
  if(!CALLMEBOT_APIKEY){ console.log('[WHATSAPP SKIPPED - NO KEY]'); return; }
  try{
    await axios.get(`https://api.callmebot.com/whatsapp.php?phone=${ADMIN_WHATSAPP}&text=${encodeURIComponent(msg)}&apikey=${CALLMEBOT_APIKEY}`, {timeout: 10000});
    console.log('[WHATSAPP SENT ✅]');
  }catch(e){ console.log('[WHATSAPP FAILED]', e.message); }
}

app.get('/health', (req,res)=>res.json({ok:true}));
// /test-key REMOVED - it leaked key info
app.get('/test-whatsapp', requireAdmin, async (req,res)=>{
  await sendWhatsApp(`🧪 CvaPay Test - Alerts WORKING! Time: ${new Date().toLocaleString()}`);
  res.json({sent:true, to: ADMIN_WHATSAPP, hasTelegram: !!(TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID), hasCallMeBot: !!CALLMEBOT_APIKEY});
});
app.get('/rate', async (req,res)=>{ res.json({from:"XAF",to:"NGN",rate:liveRate, marketRate:liveRate, margin:MARGIN_NGN, updatedAt:liveRateUpdatedAt, live:true, type:"cbn-official-true", source:liveRateSource, cbnUsdNgn, usdXaf}); });
app.get('/rate/refresh', requireAdmin, async (req,res)=>{ await fetchLiveRate(); res.json({refreshed:true, rate:liveRate, updatedAt:liveRateUpdatedAt, source:liveRateSource}); });

app.get('/sitemap.xml', (req,res)=>{
  res.type('application/xml');
  const fs = require('fs');
  const publicFile = path.join(__dirname, 'public', 'sitemap.xml');
  const rootFile = path.join(__dirname, 'sitemap.xml');
  if(fs.existsSync(publicFile)) return res.sendFile(publicFile);
  if(fs.existsSync(rootFile)) return res.sendFile(rootFile);
  return res.send(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://cvapay.online/</loc><lastmod>2026-12-20</lastmod><changefreq>hourly</changefreq><priority>1.0</priority></url></urlset>`);
});
app.get('/robots.txt', (req,res)=>{
  res.type('text/plain');
  const fs = require('fs');
  const publicFile = path.join(__dirname, 'public', 'robots.txt');
  const rootFile = path.join(__dirname, 'robots.txt');
  if(fs.existsSync(publicFile)) return res.sendFile(publicFile);
  if(fs.existsSync(rootFile)) return res.sendFile(rootFile);
  return res.send(`User-agent: *\nAllow: /\n\nSitemap: https://cvapay.online/sitemap.xml`);
});

// ===== AUTH =====
app.post('/auth/signup', (req,res)=>{
  const name = (req.body.name||"").trim();
  const phoneEmail = (req.body.phoneEmail||"").trim().toLowerCase();
  const password = req.body.password||"";
  if(!name||!phoneEmail||!password) return res.status(400).json({error:"Fill all fields"});
  if(users.find(u=>u.phoneEmail===phoneEmail)) return res.status(400).json({error:"Account already exists. Please Sign In."});
  const code = String(Math.floor(100000+Math.random()*900000));
  otps[phoneEmail]={code, name, password, time:Date.now()};
  console.log(`[SIGNUP] ${name} | ${phoneEmail} | OTP=${code}`);
  res.json({success:true, phoneEmail, message:"Code sent", autoFillCode: code});
});
app.post('/auth/verify', (req,res)=>{
  const phoneEmail=(req.body.phoneEmail||"").trim().toLowerCase();
  const code=String(req.body.code||"").trim();
  const o=otps[phoneEmail];
  if(!o || o.code!==code) return res.status(400).json({error:"Wrong code for "+phoneEmail});
  users.push({name:o.name, phoneEmail, password:o.password});
  delete otps[phoneEmail];
  sendWhatsApp(`🆕 New CvaPay User: ${o.name} (${phoneEmail})`);
  res.json({success:true, user:{name:o.name, phoneEmail}});
});
app.post('/auth/login', (req,res)=>{
  const phoneEmail=(req.body.phoneEmail||"").trim().toLowerCase();
  const password=req.body.password||"";
  const u=users.find(x=>x.phoneEmail===phoneEmail && x.password===password);
  if(!u) return res.status(400).json({error:"Wrong phone/email or password"});
  res.json({success:true, user:{name:u.name, phoneEmail:u.phoneEmail}});
});

// ===== BANK VERIFY (USER - PUBLIC) =====
app.get('/banks-ng', async (req,res)=>{
  try{
    const r = await axios.get('https://api.flutterwave.com/v3/banks/NG', {headers:{Authorization:`Bearer ${FLW_SECRET}`}});
    res.json(r.data.data);
  }catch(e){ res.status(500).json({error:"Could not load banks"}); }
});
app.post('/resolve-account', async (req,res)=>{
  const account_number = String(req.body.account_number||"").trim();
  const bank_code = String(req.body.account_bank||req.body.bank_code||"").trim();
  if(!account_number || account_number.length !== 10) return res.status(400).json({error:"Enter 10-digit account number"});
  if(!bank_code) return res.status(400).json({error:"Pick a bank first"});
  try{
    const r = await axios.post('https://api.flutterwave.com/v3/accounts/resolve', {account_number, account_bank: bank_code}, {headers:{Authorization:`Bearer ${FLW_SECRET}`, 'Content-Type':'application/json'}});
    const name = r.data?.data?.account_name || "Unknown";
    console.log(`[RESOLVE ✅] ${account_number} (${bank_code}) = ${name}`);
    res.json({success:true, account_name:name, account_number, account_bank:bank_code, data: r.data?.data});
  }catch(e){ res.status(400).json({success:false, error:"Account not found. Check number and bank.", details:e.response?.data?.message || ""}); }
});

// ===== ORDERS - MIN 100 XAF =====
app.post('/create-order', async (req,res)=>{
  const {senderName,senderPhone,receiverName,receiverAccount,receiverBankCode,receiverBankName,amountXAF,verifiedName} = req.body;
  if(!amountXAF||!receiverAccount||!receiverBankCode) return res.status(400).json({error:"Missing fields"});
  if(!receiverName || !receiverName.trim()) return res.status(400).json({error:"Please verify account first"});
  if(Number(amountXAF) < 100) return res.status(400).json({error:"Minimum is 100 XAF"});
  const currentRate = await getCurrentRate();
  const amountNGN = Math.floor(Number(amountXAF)*currentRate);
  const finalReceiverName = (verifiedName || receiverName).trim();
  const order = {id:"CVA"+Date.now(), receiptId:"RCP-"+Date.now().toString().slice(-8), senderName, senderPhone, receiverName: finalReceiverName, receiverAccount: String(receiverAccount).trim(), receiverBankCode, receiverBankName: receiverBankName || "", amountXAF:Number(amountXAF), amountNGN, rate:currentRate, fee:0, status:"waiting_payment", createdAt:new Date().toISOString(), declineReason:"", paidAt:null, verifiedManually:false, verifiedViaFlutterwave:true, verifiedName:finalReceiverName, payerPhone:"", payerNetwork:"", flwTxRef:"", flwId:"", momoSentAt:null};
  orders.push(order);
  console.log(`[NEW ORDER 🆕] ${order.id} | ${senderName} (${senderPhone}) ${amountXAF} XAF -> ${finalReceiverName} ${receiverAccount} ${amountNGN} NGN @ ${currentRate}`);
  sendWhatsApp(`🆕 New Order ${order.id}\n${senderName} (${senderPhone}) sends ${amountXAF} XAF\nReceiver: ${finalReceiverName} - ${receiverAccount} gets ${amountNGN} NGN @ ${currentRate}\nWaiting for MoMo payment.`);
  res.json({success:true, order, payInstructions:{mtnNumber:"681548365", mtnName:"Na Eteh", orangeNumber:"689352097", orangeName:"Solomon Ekene", amount:amountXAF, reference:order.id}});
});

// ===== FLUTTERWAVE MOMO POP-UP - KEPT FOR WHEN FLW ENABLES IT =====
app.post('/pay-momo', async (req,res)=>{
  const {orderId, payerPhone, network, payerName, payerEmail} = req.body;
  const order = orders.find(o=>o.id===orderId);
  if(!order) return res.status(404).json({error:"Order not found"});
  if(order.status === "payout_sent") return res.status(400).json({error:"Order already paid out"});
  if(!payerPhone || !network) return res.status(400).json({error:"Enter MoMo number and pick MTN or Orange"});
  const net = String(network).toUpperCase();
  if(net !== "MTN" && net !== "ORANGEMONEY") return res.status(400).json({error:"Network must be MTN or ORANGEMONEY"});
  let clean = String(payerPhone).replace(/\D/g,'');
  if(clean.startsWith('237')) clean = clean.slice(3);
  if(clean.length !== 9) return res.status(400).json({error:"Enter 9-digit number e.g. 670123456"});
  const fullPhone = '237' + clean;
  const tx_ref = order.id + '-' + Date.now();
  try{
    const r = await axios.post('https://api.flutterwave.com/v3/charges?type=mobile_money_franco', {amount: order.amountXAF, currency: "XAF", email: payerEmail || "customer@cvapay.online", phone_number: fullPhone, fullname: payerName || order.senderName || "CvaPay Customer", tx_ref, country: "CM", network: net, redirect_url: "https://cvapay.online/", meta: { orderId: order.id }}, {headers:{Authorization:`Bearer ${FLW_SECRET}`, 'Content-Type':'application/json'}});
    order.flwTxRef = tx_ref; order.flwId = r.data?.data?.id; order.payerPhone = fullPhone; order.payerNetwork = net; order.status = "waiting_momo_approval"; order.momoSentAt = new Date().toISOString();
    sendWhatsApp(`📲 MoMo Pop-up sent to ${fullPhone} (${net}) for Order ${order.id} - ${order.amountXAF} XAF. Waiting for PIN.`);
    res.json({success:true, message:"Check your phone! Enter MoMo PIN.", order, flw:r.data?.data});
  }catch(e){ console.log('[MOMO CHARGE FAILED]', e.response?.data || e.message); res.status(500).json({error:"MoMo charge failed", details:e.response?.data || e.message}); }
});
app.get('/payment-status/:orderId', async (req,res)=>{
  const order = orders.find(o=>o.id===req.params.orderId);
  if(!order) return res.status(404).json({error:"Not found"});
  if(order.status === "paid_momo" || order.status === "payout_sent") return res.json({status:order.status, order});
  if(!order.flwId) return res.json({status:order.status, order});
  try{
    const r = await axios.get(`https://api.flutterwave.com/v3/transactions/${order.flwId}/verify`, {headers:{Authorization:`Bearer ${FLW_SECRET}`}});
    if(r.data?.data?.status === "successful" && order.status !== "paid_momo"){
      order.status = "paid_momo"; order.paidAt = new Date().toISOString();
      sendWhatsApp(`✅ PAYMENT RECEIVED! Order ${order.id}\n${order.amountXAF} XAF via ${order.payerNetwork} (${order.payerPhone})\nPay ${order.amountNGN} NGN to ${order.receiverName} - ${order.receiverAccount}`);
    }
    res.json({status:order.status, flwStatus:r.data?.data?.status, order});
  }catch(e){ res.json({status:order.status, order}); }
});
app.post('/webhook/flutterwave', async (req,res)=>{
  try{
    const data = req.body?.data;
    if(data?.status === "successful" && data?.tx_ref){
      const orderId = data.meta?.orderId || String(data.tx_ref).split('-')[0];
      const order = orders.find(o=>o.id===orderId || o.flwTxRef===data.tx_ref);
      if(order && order.status !== "paid_momo" && order.status !== "payout_sent"){
        order.status = "paid_momo"; order.paidAt = new Date().toISOString();
        if(!order.flwId) order.flwId = data.id;
        sendWhatsApp(`✅ PAYMENT RECEIVED! Order ${order.id} - ${order.amountXAF} XAF. Pay ${order.amountNGN} NGN to ${order.receiverName} now.`);
      }
    }
    res.json({ok:true});
  }catch(e){ res.json({ok:true}); }
});
app.post('/notify-sent', (req,res)=>{
  const {orderId, payMethod} = req.body;
  const order = orders.find(o=>o.id===orderId);
  if(!order) return res.status(404).json({error:"Order not found"});
  if(order.status==="payout_sent") return res.status(400).json({error:"Already paid"});
  if(order.status==="paid_momo") return res.status(400).json({error:"Payment already confirmed via MoMo"});
  order.status = "user_claims_sent"; order.payMethod = payMethod || "MTN MoMo"; order.sentAt = new Date().toISOString(); order.declineReason = "";
  sendWhatsApp(`⚠️ URGENT - Verify Payment!\nOrder: ${order.id}\n${order.senderName} (${order.senderPhone}) says they sent ${order.amountXAF} XAF via ${order.payMethod}\nPay: ${order.amountNGN} NGN to ${order.receiverName} - ${order.receiverAccount}`);
  res.json({success:true, order});
});

// ===== ADMIN - ALL PROTECTED BY requireAdmin =====
app.post('/verify-account', requireAdmin, async (req,res)=>{
  const {orderId, account_number, account_bank} = req.body;
  const order = orders.find(o=>o.id===orderId);
  try{
    const r = await axios.post('https://api.flutterwave.com/v3/accounts/resolve',{account_number, account_bank},{headers:{Authorization:`Bearer ${FLW_SECRET}`}});
    const name = r.data?.data?.account_name || "Unknown";
    if(order){ order.verifiedViaFlutterwave=true; order.verifiedName=name; order.receiverName=name; }
    res.json({success:true, account_name:name, data: r.data?.data});
  }catch(e){ res.status(500).json({success:false, error:"Verify failed", details:e.response?.data||e.message}); }
});
app.post('/admin-manual-verify', requireAdmin, (req,res)=>{
  const order=orders.find(o=>o.id===req.body.orderId); if(!order) return res.status(404).json({error:"Not found"});
  order.verifiedManually=true; order.verifiedName=req.body.verifiedName||"Verified manually by admin";
  if(req.body.verifiedName) order.receiverName = req.body.verifiedName;
  res.json({success:true, order});
});
app.post('/admin-decline', requireAdmin, (req,res)=>{
  const order=orders.find(o=>o.id===req.body.orderId); if(!order) return res.status(404).json({error:"Not found"});
  order.status="payment_not_received"; order.declineReason=req.body.reason||"Payment not received. Please check and send again with correct Reference.";
  res.json({success:true, order});
});
app.post('/admin-confirm', requireAdmin, async (req,res)=>{
  const order=orders.find(o=>o.id===req.body.orderId); if(!order) return res.status(404).json({error:"Not found"});
  if(order.status!=="paid_momo" && order.status!=="user_claims_sent" && order.status!=="waiting_payment") return res.status(400).json({error:"Order already processed: "+order.status});
  if(!order.verifiedManually && !order.verifiedViaFlutterwave) return res.status(400).json({error:"SAFETY BLOCK: Verify account first"});
  try{
    const r=await axios.post('https://api.flutterwave.com/v3/transfers',{account_bank:order.receiverBankCode,account_number:order.receiverAccount,amount:order.amountNGN,narration:`CvaPay ${order.id}`,currency:"NGN",reference:order.id,debit_currency:"NGN"},{headers:{Authorization:`Bearer ${FLW_SECRET}`}});
    order.status="payout_sent"; order.paidAt=new Date().toISOString();
    sendWhatsApp(`💸 PAYOUT SENT ✅ Order ${order.id}\n${order.amountNGN} NGN to ${order.receiverName} - ${order.receiverAccount}`);
    res.json({success:true,order});
  }catch(e){ res.status(500).json({error:"Payout failed",details:e.response?.data||e.message}); }
});
// New secure admin routes used by admin-cva-7821.html
app.get('/admin/orders', requireAdmin, (req,res)=>{ res.json([...orders].reverse()); });
app.post('/admin/rate', requireAdmin, async (req,res)=>{
  const newRate = parseFloat(req.body.rate);
  if(!newRate || newRate<=0) return res.status(400).json({error:"Invalid rate"});
  liveRate = newRate; liveRateUpdatedAt = new Date().toISOString(); liveRateSource = "manual-admin";
  res.json({success:true, rate:liveRate});
});
app.post('/admin/approve', requireAdmin, (req,res)=>{ // alias for admin-confirm
  const order=orders.find(o=>o.id===req.body.orderId); if(!order) return res.status(404).json({error:"Not found"});
  // For manual approve flow, just mark as paid_momo so confirm can payout - or call confirm logic via redirect
  res.json({success:true, order, note:"Use Mark Paid to payout via Flutterwave"});
});
app.post('/admin/mark-paid', requireAdmin, async (req,res)=>{
  const order=orders.find(o=>o.id===req.body.orderId); if(!order) return res.status(404).json({error:"Not found"});
  if(order.status!=="paid_momo" && order.status!=="user_claims_sent" && order.status!=="waiting_payment") return res.status(400).json({error:"Order already processed: "+order.status});
  if(!order.verifiedManually && !order.verifiedViaFlutterwave) return res.status(400).json({error:"SAFETY BLOCK: Verify account first"});
  try{
    const r=await axios.post('https://api.flutterwave.com/v3/transfers',{account_bank:order.receiverBankCode,account_number:order.receiverAccount,amount:order.amountNGN,narration:`CvaPay ${order.id}`,currency:"NGN",reference:order.id,debit_currency:"NGN"},{headers:{Authorization:`Bearer ${FLW_SECRET}`}});
    order.status="payout_sent"; order.paidAt=new Date().toISOString();
    sendWhatsApp(`💸 PAYOUT SENT ✅ Order ${order.id}\n${order.amountNGN} NGN to ${order.receiverName} - ${order.receiverAccount}`);
    res.json({success:true,order});
  }catch(e){ res.status(500).json({error:"Payout failed",details:e.response?.data||e.message}); }
});
app.post('/admin/decline', requireAdmin, (req,res)=>{
  const order=orders.find(o=>o.id===req.body.orderId); if(!order) return res.status(404).json({error:"Not found"});
  order.status="payment_not_received"; order.declineReason=req.body.reason||"Payment not received. Please check and send again with correct Reference.";
  res.json({success:true, order});
});
// Legacy /orders - NOW PROTECTED, old ?adminKey=cvapay123 will FAIL
app.get('/orders', requireAdmin, (req,res)=>{ res.json([...orders].reverse()); });
app.get('/order/:id', (req,res)=>{
  const o = orders.find(x=>x.id===req.params.id);
  if(!o) return res.status(404).json({error:"Order not found"});
  res.json({id:o.id, receiptId:o.receiptId||"", status:o.status, declineReason:o.declineReason||"", amountXAF:o.amountXAF, amountNGN:o.amountNGN, rate:o.rate, receiverName:o.receiverName, receiverAccount:o.receiverAccount, receiverBankCode:o.receiverBankCode, receiverBankName:o.receiverBankName||"", senderName:o.senderName, senderPhone:o.senderPhone, payMethod:o.payMethod||'', payerPhone:o.payerPhone||'', payerNetwork:o.payerNetwork||'', createdAt:o.createdAt, sentAt:o.sentAt||null, paidAt:o.paidAt||null});
});
app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
app.listen(PORT,()=>console.log(`CvaPay on ${PORT}`));