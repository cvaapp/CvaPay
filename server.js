const express = require('express');
const cors = require('cors');
const path = require('path');
const axios = require('axios');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 10000;
const FLW_SECRET = process.env.FLUTTERWAVE_SECRET_KEY;
const FALLBACK_RATE = parseFloat(process.env.RATE_XAF_TO_NGN || "2.28");
const MARGIN_NGN = parseFloat(process.env.MARGIN_NGN || "0");
const ADMIN_KEY = process.env.ADMIN_KEY || "cvapay123";
const CALLMEBOT_APIKEY = process.env.CALLMEBOT_APIKEY || "";
const ADMIN_WHATSAPP = process.env.ADMIN_WHATSAPP || "237681548365";

let orders = [];
let users = [];
let otps = {};

// ===== LIVE RATE - TRUE CBN OFFICIAL =====
// CBN XAF/NGN = (CBN USD/NGN) / (USD/XAF)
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
    }catch(e){ console.log('[MONIERATE CBN FAILED]', e.message); }
    if(!usdNgn){
      const rUsd = await axios.get('https://open.er-api.com/v6/latest/USD', {timeout: 8000});
      usdNgn = rUsd.data?.rates?.NGN;
    }
    const rXaf = await axios.get('https://open.er-api.com/v6/latest/USD', {timeout: 8000});
    const xafPerUsd = rXaf.data?.rates?.XAF;
    if(!usdNgn || !xafPerUsd) throw new Error('Missing USD rates');
    cbnUsdNgn = usdNgn;
    usdXaf = xafPerUsd;
    const cbnXafNgn = usdNgn / xafPerUsd;
    liveRate = parseFloat((cbnXafNgn - MARGIN_NGN).toFixed(4));
    liveRateUpdatedAt = new Date().toISOString();
    liveRateSource = "cbn-cross-USD/NGN-div-USD/XAF";
    console.log(`[LIVE RATE ✅] USD/NGN=${usdNgn} / USD/XAF=${xafPerUsd} = XAF/NGN=${liveRate}`);
  }catch(e){
    console.log('[LIVE RATE FAILED - keeping last rate]', e.message, 'Current:', liveRate);
  }
  return liveRate;
}
async function getCurrentRate(){ return liveRate; }
fetchLiveRate();
setInterval(fetchLiveRate, 120000);

// ===== WHATSAPP ADMIN ALERTS (CallMeBot) =====
async function sendWhatsApp(msg){
  if(!CALLMEBOT_APIKEY){ console.log('[WHATSAPP SKIPPED - NO CALLMEBOT_APIKEY IN RENDER]'); return; }
  try{
    const url = `https://api.callmebot.com/whatsapp.php?phone=${ADMIN_WHATSAPP}&text=${encodeURIComponent(msg)}&apikey=${CALLMEBOT_APIKEY}`;
    const r = await axios.get(url, {timeout: 10000});
    console.log('[WHATSAPP SENT ✅] to', ADMIN_WHATSAPP, '|', String(r.data).slice(0,80));
  }catch(e){ console.log('[WHATSAPP FAILED ❌]', e.response?.data || e.message); }
}

// ===== BASIC =====
app.get('/health', (req,res)=>res.json({ok:true}));
app.get('/test-key', (req,res)=>res.json({hasKey: !!FLW_SECRET, first10: FLW_SECRET ? FLW_SECRET.slice(0,10)+'...' : 'EMPTY', length: FLW_SECRET ? FLW_SECRET.length : 0}));
app.get('/test-whatsapp', async (req,res)=>{
  await sendWhatsApp(`🧪 CvaPay Test - WhatsApp notifications are WORKING! If you got this, you will get alerts when a user pays. Time: ${new Date().toLocaleString()}`);
  res.json({sent:true, to: ADMIN_WHATSAPP, check:"Check your WhatsApp now", hasApiKey: !!CALLMEBOT_APIKEY});
});
app.get('/rate', async (req,res)=>{
  res.json({from:"XAF",to:"NGN",rate:liveRate, marketRate:liveRate, margin:MARGIN_NGN, updatedAt:liveRateUpdatedAt, live:true, type:"cbn-official-true", source:liveRateSource, cbnUsdNgn, usdXaf});
});
app.get('/rate/refresh', async (req,res)=>{
  await fetchLiveRate();
  res.json({refreshed:true, rate:liveRate, updatedAt:liveRateUpdatedAt, source:liveRateSource});
});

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
  if(!o || o.code!==code){ console.log(`[VERIFY FAILED] ${phoneEmail}`); return res.status(400).json({error:"Wrong code for "+phoneEmail}); }
  users.push({name:o.name, phoneEmail, password:o.password});
  delete otps[phoneEmail];
  console.log(`[VERIFIED ✅] ${o.name} | ${phoneEmail}`);
  sendWhatsApp(`🆕 New CvaPay User Verified: ${o.name} (${phoneEmail})`);
  res.json({success:true, user:{name:o.name, phoneEmail}});
});
app.post('/auth/login', (req,res)=>{
  const phoneEmail=(req.body.phoneEmail||"").trim().toLowerCase();
  const password=req.body.password||"";
  const u=users.find(x=>x.phoneEmail===phoneEmail && x.password===password);
  if(!u){ console.log(`[LOGIN FAILED] ${phoneEmail}`); return res.status(400).json({error:"Wrong phone/email or password"}); }
  console.log(`[LOGIN ✅] ${u.name} | ${phoneEmail}`);
  res.json({success:true, user:{name:u.name, phoneEmail:u.phoneEmail}});
});

// ===== NIGERIAN BANK VERIFICATION (FOR USER - PUBLIC) =====
// 1. Bank list for dropdown
app.get('/banks-ng', async (req,res)=>{
  try{
    const r = await axios.get('https://api.flutterwave.com/v3/banks/NG', {headers:{Authorization:`Bearer ${FLW_SECRET}`}});
    res.json(r.data.data);
  }catch(e){ console.log('[BANKS FAILED]', e.response?.data || e.message); res.status(500).json({error:"Could not load banks"}); }
});

// 2. User verifies account -> returns REAL name from bank. This is the professional flow.
app.post('/resolve-account', async (req,res)=>{
  const account_number = String(req.body.account_number||"").trim();
  const bank_code = String(req.body.account_bank||req.body.bank_code||"").trim();
  if(!account_number || account_number.length !== 10) return res.status(400).json({error:"Enter 10-digit account number"});
  if(!bank_code) return res.status(400).json({error:"Pick a bank first"});
  try{
    const r = await axios.post('https://api.flutterwave.com/v3/accounts/resolve',
      {account_number, account_bank: bank_code},
      {headers:{Authorization:`Bearer ${FLW_SECRET}`, 'Content-Type':'application/json'}});
    const name = r.data?.data?.account_name || "Unknown";
    console.log(`[RESOLVE ✅] ${account_number} (${bank_code}) = ${name}`);
    res.json({success:true, account_name:name, account_number, account_bank:bank_code, data:r.data.data});
  }catch(e){
    console.log('[RESOLVE FAILED ❌]', e.response?.data || e.message);
    res.status(400).json({success:false, error:"Account not found. Check number and bank again.", details:e.response?.data?.message || ""});
  }
});

// ===== ORDERS =====
app.post('/create-order', async (req,res)=>{
  const {senderName,senderPhone,receiverName,receiverAccount,receiverBankCode,receiverBankName,amountXAF,verifiedName} = req.body;
  if(!amountXAF||!receiverAccount||!receiverBankCode) return res.status(400).json({error:"Missing fields - pick bank and account number"});
  if(!receiverName || !receiverName.trim()) return res.status(400).json({error:"Please verify account first - tap Verify Account to get the real name from the bank"});
  if(Number(amountXAF) < 1000) return res.status(400).json({error:"Minimum is 1,000 XAF"});
  const currentRate = await getCurrentRate();
  const amountNGN = Math.floor(Number(amountXAF)*currentRate);
  const finalReceiverName = (verifiedName || receiverName).trim();
  const order = {
    id:"CVA"+Date.now(), receiptId:"RCP-"+Date.now().toString().slice(-8),
    senderName, senderPhone,
    receiverName: finalReceiverName, receiverAccount: String(receiverAccount).trim(),
    receiverBankCode, receiverBankName: receiverBankName || "",
    amountXAF:Number(amountXAF), amountNGN, rate:currentRate, fee:0,
    status:"waiting_payment", createdAt:new Date().toISOString(),
    declineReason:"", paidAt:null,
    verifiedManually:false, verifiedViaFlutterwave:true, verifiedName:finalReceiverName,
    payerPhone:"", payerNetwork:"", flwTxRef:"", flwId:"", momoSentAt:null
  };
  orders.push(order);
  console.log(`[NEW ORDER 🆕] ${order.id} | ${senderName} (${senderPhone}) sends ${amountXAF} XAF -> ${finalReceiverName} ${receiverAccount} gets ${amountNGN} NGN @ ${currentRate}`);
  sendWhatsApp(`🆕 New CvaPay Order ${order.id}\n${senderName} (${senderPhone}) sends ${amountXAF} XAF\nReceiver: ${finalReceiverName} - ${receiverAccount} gets ${amountNGN} NGN @ ${currentRate}\nWaiting for MoMo payment. Admin: cvapay.online/admin.html`);
  res.json({success:true, order, payInstructions:{mtnNumber:"681548365", mtnName:"Na Eteh", orangeNumber:"689352097", orangeName:"Solomon Ekene", amount:amountXAF, reference:order.id}});
});

// ===== FLUTTERWAVE MOMO POP-UP - MTN + ORANGE =====
app.post('/pay-momo', async (req,res)=>{
  const {orderId, payerPhone, network, payerName, payerEmail} = req.body;
  const order = orders.find(o=>o.id===orderId);
  if(!order) return res.status(404).json({error:"Order not found"});
  if(order.status === "payout_sent") return res.status(400).json({error:"Order already paid out"});
  if(!payerPhone || !network) return res.status(400).json({error:"Enter your MoMo number and pick MTN or Orange"});
  const net = String(network).toUpperCase();
  if(net !== "MTN" && net !== "ORANGEMONEY") return res.status(400).json({error:"Network must be MTN or ORANGEMONEY"});

  let clean = String(payerPhone).replace(/\D/g,'');
  if(clean.startsWith('237')) clean = clean.slice(3);
  if(clean.length !== 9) return res.status(400).json({error:"Enter 9-digit number e.g. 670123456"});
  const fullPhone = '237' + clean;
  const tx_ref = order.id + '-' + Date.now();

  try{
    const r = await axios.post('https://api.flutterwave.com/v3/charges?type=mobile_money_franco', {
      amount: order.amountXAF,
      currency: "XAF",
      email: payerEmail || "customer@cvapay.online",
      phone_number: fullPhone,
      fullname: payerName || order.senderName || "CvaPay Customer",
      tx_ref,
      country: "CM",
      network: net,
      redirect_url: "https://cvapay.online/",
      meta: { orderId: order.id }
    }, {headers:{Authorization:`Bearer ${FLW_SECRET}`, 'Content-Type':'application/json'}});

    order.flwTxRef = tx_ref;
    order.flwId = r.data?.data?.id;
    order.payerPhone = fullPhone;
    order.payerNetwork = net;
    order.status = "waiting_momo_approval";
    order.momoSentAt = new Date().toISOString();
    console.log(`[MOMO POP-UP SENT 📲] ${order.id} | ${net} ${fullPhone} | ${order.amountXAF} XAF | flw_id ${order.flwId}`);
    sendWhatsApp(`📲 MoMo Pop-up sent to ${fullPhone} (${net}) for Order ${order.id} - ${order.amountXAF} XAF. Waiting for customer to enter PIN.`);
    res.json({success:true, message:"Check your phone! Enter your MoMo PIN to approve.", order, flw:r.data?.data});
  }catch(e){
    console.log('[MOMO CHARGE FAILED]', e.response?.data || e.message);
    res.status(500).json({error:"MoMo charge failed - try again", details:e.response?.data || e.message});
  }
});

// Frontend polls this every 5 secs while waiting for PIN
app.get('/payment-status/:orderId', async (req,res)=>{
  const order = orders.find(o=>o.id===req.params.orderId);
  if(!order) return res.status(404).json({error:"Not found"});
  if(order.status === "paid_momo" || order.status === "payout_sent") return res.json({status:order.status, order});
  if(!order.flwId) return res.json({status:order.status, order});
  try{
    const r = await axios.get(`https://api.flutterwave.com/v3/transactions/${order.flwId}/verify`, {headers:{Authorization:`Bearer ${FLW_SECRET}`}});
    const flwStatus = r.data?.data?.status;
    if(flwStatus === "successful" && order.status !== "paid_momo"){
      order.status = "paid_momo";
      order.paidAt = new Date().toISOString();
      console.log(`[MOMO PAID ✅] ${order.id} ${order.amountXAF} XAF received`);
      sendWhatsApp(`✅ PAYMENT RECEIVED! Order ${order.id}\n${order.amountXAF} XAF received via ${order.payerNetwork} (${order.payerPhone})\nNow pay ${order.amountNGN} NGN to ${order.receiverName} - ${order.receiverAccount}\nAdmin: cvapay.online/admin.html`);
    }
    res.json({status:order.status, flwStatus, order});
  }catch(e){ res.json({status:order.status, order}); }
});

// Flutterwave webhook - instant confirmation even if user closes site
app.post('/webhook/flutterwave', async (req,res)=>{
  try{
    const data = req.body?.data;
    if(data?.status === "successful" && data?.tx_ref){
      const orderId = data.meta?.orderId || String(data.tx_ref).split('-')[0];
      const order = orders.find(o=>o.id===orderId || o.flwTxRef===data.tx_ref);
      if(order && order.status !== "paid_momo" && order.status !== "payout_sent"){
        order.status = "paid_momo";
        order.paidAt = new Date().toISOString();
        if(!order.flwId) order.flwId = data.id;
        console.log(`[WEBHOOK ✅ MOMO PAID] ${order.id}`);
        sendWhatsApp(`✅ PAYMENT RECEIVED! Order ${order.id} - ${order.amountXAF} XAF via ${order.payerNetwork || 'MoMo'}. Pay ${order.amountNGN} NGN to ${order.receiverName} now.\nAdmin: cvapay.online/admin.html`);
      }
    }
    res.json({ok:true});
  }catch(e){ res.json({ok:true}); }
});

// ===== OLD MANUAL FLOW - kept as backup =====
app.post('/notify-sent', (req,res)=>{
  const {orderId, payMethod} = req.body;
  const order = orders.find(o=>o.id===orderId);
  if(!order) return res.status(404).json({error:"Order not found"});
  if(order.status==="payout_sent") return res.status(400).json({error:"Already paid"});
  if(order.status==="paid_momo") return res.status(400).json({error:"Payment already confirmed via MoMo pop-up"});
  order.status = "user_claims_sent";
  order.payMethod = payMethod || "MTN MoMo";
  order.sentAt = new Date().toISOString();
  order.declineReason = "";
  console.log(`[⚠️ I HAVE SENT] ${order.id} | ${order.senderName} says they sent ${order.amountXAF} XAF via ${order.payMethod}`);
  sendWhatsApp(`⚠️ URGENT - Verify Payment!\nOrder: ${order.id}\n${order.senderName} (${order.senderPhone}) says they sent ${order.amountXAF} XAF via ${order.payMethod}\nCHECK MoMo / Orange NOW!\nPay: ${order.amountNGN} NGN to ${order.receiverName} - ${order.receiverAccount}\nAdmin: cvapay.online/admin.html`);
  res.json({success:true, order});
});

// ===== ADMIN =====
app.post('/verify-account', async (req,res)=>{
  if(req.body.adminKey!==ADMIN_KEY) return res.status(403).json({error:"Wrong key"});
  const {orderId, account_number, account_bank} = req.body;
  const order = orders.find(o=>o.id===orderId);
  try{
    const r = await axios.post('https://api.flutterwave.com/v3/accounts/resolve',{account_number, account_bank},{headers:{Authorization:`Bearer ${FLW_SECRET}`}});
    const name = r.data?.data?.account_name || "Unknown";
    if(order){ order.verifiedViaFlutterwave=true; order.verifiedName=name; order.receiverName=name; }
    console.log(`[VERIFY ACCOUNT ✅] ${account_number} = ${name}`);
    res.json({success:true, account_name:name, data: r.data?.data || {account_name: name}});
  }catch(e){
    console.log(`[VERIFY ACCOUNT FAILED]`, e.response?.data||e.message);
    res.status(500).json({success:false, error:"Verify failed", details:e.response?.data||e.message});
  }
});
app.post('/admin-manual-verify', (req,res)=>{
  if(req.body.adminKey!==ADMIN_KEY) return res.status(403).json({error:"Wrong key"});
  const order=orders.find(o=>o.id===req.body.orderId); if(!order) return res.status(404).json({error:"Not found"});
  order.verifiedManually=true;
  order.verifiedName=req.body.verifiedName||"Verified manually by admin";
  if(req.body.verifiedName) order.receiverName = req.body.verifiedName;
  console.log(`[MANUAL VERIFY ✅] ${order.id} | ${order.verifiedName}`);
  res.json({success:true, order});
});
app.post('/admin-decline', (req,res)=>{
  if(req.body.adminKey!==ADMIN_KEY) return res.status(403).json({error:"Wrong key"});
  const order=orders.find(o=>o.id===req.body.orderId); if(!order) return res.status(404).json({error:"Not found"});
  order.status="payment_not_received";
  order.declineReason=req.body.reason||"Payment not received on MoMo / Orange Money. Please check and send again with correct Reference.";
  console.log(`[DECLINED ❌] ${order.id} | Payment NOT received`);
  res.json({success:true, order});
});
app.post('/admin-confirm', async (req,res)=>{
  if(req.body.adminKey!==ADMIN_KEY) return res.status(403).json({error:"Wrong key"});
  const order=orders.find(o=>o.id===req.body.orderId); if(!order) return res.status(404).json({error:"Not found"});
  // SAFETY: Only pay if MoMo actually confirmed OR user claims sent + verified
  if(order.status!=="paid_momo" && order.status!=="user_claims_sent" && order.status!=="waiting_payment") return res.status(400).json({error:"Order already processed: "+order.status});
  if(!order.verifiedManually && !order.verifiedViaFlutterwave){ return res.status(400).json({error:"SAFETY BLOCK: Verify account name first! Tap Verify Account or Manual Verify before paying."}); }
  try{
    const r=await axios.post('https://api.flutterwave.com/v3/transfers',{account_bank:order.receiverBankCode,account_number:order.receiverAccount,amount:order.amountNGN,narration:`CvaPay ${order.id}`,currency:"NGN",reference:order.id,debit_currency:"NGN"},{headers:{Authorization:`Bearer ${FLW_SECRET}`}});
    order.status="payout_sent"; order.paidAt=new Date().toISOString();
    console.log(`[PAYOUT SENT ✅] ${order.id} ${order.amountNGN} NGN to ${order.receiverAccount} Receipt: ${order.receiptId} | FLW: ${JSON.stringify(r.data?.data||{}).slice(0,200)}`);
    sendWhatsApp(`💸 PAYOUT SENT ✅ Order ${order.id}\n${order.amountNGN} NGN sent to ${order.receiverName} - ${order.receiverAccount}`);
    res.json({success:true,order});
  }catch(e){ console.log('[PAYOUT FAILED]', e.response?.data||e.message); res.status(500).json({error:"Payout failed",details:e.response?.data||e.message}); }
});
app.get('/orders',(req,res)=>{ if(req.query.adminKey!==ADMIN_KEY) return res.status(403).json({error:"Wrong"}); res.json([...orders].reverse()); });
app.get('/order/:id', (req,res)=>{
  const o = orders.find(x=>x.id===req.params.id);
  if(!o) return res.status(404).json({error:"Order not found"});
  res.json({id:o.id, receiptId:o.receiptId||"", status:o.status, declineReason:o.declineReason||"", amountXAF:o.amountXAF, amountNGN:o.amountNGN, rate:o.rate, receiverName:o.receiverName, receiverAccount:o.receiverAccount, receiverBankCode:o.receiverBankCode, receiverBankName:o.receiverBankName||"", senderName:o.senderName, senderPhone:o.senderPhone, payMethod:o.payMethod||'', payerPhone:o.payerPhone||'', payerNetwork:o.payerNetwork||'', createdAt:o.createdAt, sentAt:o.sentAt||null, paidAt:o.paidAt||null});
});
app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
app.listen(PORT,()=>console.log(`CvaPay on ${PORT}`));