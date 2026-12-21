const express = require('express');
const cors = require('cors');
const path = require('path');
const axios = require('axios');
require('dotenv').config();
const app = express();
app.use(cors()); app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
const PORT = process.env.PORT || 10000;
const FLW_SECRET = process.env.FLUTTERWAVE_SECRET_KEY;
const FALLBACK_RATE = parseFloat(process.env.RATE_XAF_TO_NGN || "2.28");
const MARGIN_NGN = parseFloat(process.env.MARGIN_NGN || "0");
const ADMIN_KEY = process.env.ADMIN_KEY || "cvapay123";
const CALLMEBOT_APIKEY = process.env.CALLMEBOT_APIKEY || "";
const ADMIN_WHATSAPP = process.env.ADMIN_WHATSAPP || "237681548365";
let orders = []; let users = []; let otps = {};

// ===== FIXED LIVE RATE - TRUE CBN OFFICIAL =====
// FIX 1: Frankfurter REMOVED - it gives Euro-peg rate 2.36, NOT CBN.
// FIX 2: CBN XAF/NGN = (CBN USD/NGN) / (USD/XAF)
//        Example today: 1397.99 / 612.50 = 2.2823 = True CBN
// FIX 3: Background auto-update every 2 mins, no more 5-min cache block.
// FIX 4: No multiplier, no premium, no Grey.
let liveRate = FALLBACK_RATE;
let liveRateUpdatedAt = null;
let liveRateSource = "fallback-2.28";
let cbnUsdNgn = null;
let usdXaf = null;

async function fetchLiveRate(){
  try{
    // Step 1: Get CBN USD/NGN from Monierate CBN (most accurate for CBN)
    // Fallback to er-api USD if Monierate fails
    let usdNgn = null;
    try{
      const rCbn = await axios.get('https://api.monierate.com/v1/rates?currency=USD&source=cbn', {timeout: 8000});
      // Monierate returns { data: { USD: { buy, sell } } } or similar - try all shapes
      const d = rCbn.data?.data?.USD || rCbn.data?.USD || rCbn.data;
      const buy = d?.buy || d?.sell || d?.rate;
      if(buy && buy > 1000 && buy < 2000) usdNgn = parseFloat(buy);
    }catch(e){ console.log('[MONIERATE CBN FAILED]', e.message); }

    if(!usdNgn){
      const rUsd = await axios.get('https://open.er-api.com/v6/latest/USD', {timeout: 8000});
      usdNgn = rUsd.data?.rates?.NGN;
      console.log('[CBN USD/NGN via er-api USD]', usdNgn);
    } else {
      console.log('[CBN USD/NGN via Monierate]', usdNgn);
    }

    // Step 2: Get USD/XAF (XAF is pegged, very stable ~ 600-615)
    const rXaf = await axios.get('https://open.er-api.com/v6/latest/USD', {timeout: 8000});
    const xafPerUsd = rXaf.data?.rates?.XAF;
    if(!usdNgn || !xafPerUsd) throw new Error('Missing USD rates');

    cbnUsdNgn = usdNgn;
    usdXaf = xafPerUsd;

    // Step 3: TRUE CBN XAF/NGN = USD/NGN ÷ USD/XAF
    const cbnXafNgn = usdNgn / xafPerUsd;
    liveRate = parseFloat((cbnXafNgn - MARGIN_NGN).toFixed(4));
    liveRateUpdatedAt = new Date().toISOString();
    liveRateSource = "cbn-cross-USD/NGN-div-USD/XAF";
    console.log(`[LIVE RATE ✅ TRUE CBN] USD/NGN=${usdNgn} / USD/XAF=${xafPerUsd} = XAF/NGN=${liveRate}`);
  }catch(e){
    console.log('[LIVE RATE FAILED - keeping last rate]', e.message, 'Current:', liveRate);
  }
  return liveRate;
}
async function getCurrentRate(){
  return liveRate; // Always return last live rate, background updater keeps it fresh
}
// Auto-update in background every 2 mins - truly live
fetchLiveRate();
setInterval(fetchLiveRate, 120000);

async function sendWhatsApp(msg){
  if(!CALLMEBOT_APIKEY) return;
  try{ await axios.get(`https://api.callmebot.com/whatsapp.php?phone=${ADMIN_WHATSAPP}&text=${encodeURIComponent(msg)}&apikey=${CALLMEBOT_APIKEY}`); console.log('[WHATSAPP SENT ✅]'); }catch(e){ console.log('[WHATSAPP FAILED]', e.message); }
}

app.get('/health', (req,res)=>res.json({ok:true}));
app.get('/test-key', (req,res)=>res.json({hasKey: !!FLW_SECRET, first10: FLW_SECRET? FLW_SECRET.slice(0,10)+'...' : 'EMPTY', length: FLW_SECRET? FLW_SECRET.length : 0}));
app.get('/rate', async (req,res)=>{
  res.json({from:"XAF",to:"NGN",rate:liveRate, marketRate:liveRate, margin:MARGIN_NGN, updatedAt:liveRateUpdatedAt, live:true, type:"cbn-official-true", source:liveRateSource, cbnUsdNgn:cbnUsdNgn, usdXaf:usdXaf});
});
// Force refresh now - use this to test: open cvapay.online/rate/refresh
app.get('/rate/refresh', async (req,res)=>{
  await fetchLiveRate();
  res.json({refreshed:true, rate:liveRate, updatedAt:liveRateUpdatedAt, source:liveRateSource});
});

app.get('/sitemap.xml', (req,res)=>{
  res.type('application/xml');
  const rootFile = path.join(__dirname, 'sitemap.xml');
  const publicFile = path.join(__dirname, 'public', 'sitemap.xml');
  const fs = require('fs');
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
app.post('/create-order', async (req,res)=>{
  const {senderName,senderPhone,receiverName,receiverAccount,receiverBankCode,amountXAF}=req.body;
  if(!amountXAF||!receiverAccount||!receiverBankCode) return res.status(400).json({error:"Missing fields"});
  const currentRate = await getCurrentRate();
  const amountNGN=Math.floor(amountXAF*currentRate);
  const order={id:"CVA"+Date.now(),receiptId:"RCP-"+Date.now().toString().slice(-8),senderName,senderPhone,receiverName,receiverAccount,receiverBankCode,amountXAF:Number(amountXAF),amountNGN,rate:currentRate,fee:0,status:"waiting_payment",createdAt:new Date().toISOString(),declineReason:"",paidAt:null,verifiedManually:false,verifiedViaFlutterwave:false,verifiedName:""};
  orders.push(order);
  console.log(`[NEW ORDER 🆕] ${order.id} | ${senderName} (${senderPhone}) sends ${amountXAF} XAF -> ${receiverName} ${receiverAccount} gets ${amountNGN} NGN @ rate ${currentRate}`);
  sendWhatsApp(`🆕 New CvaPay Order ${order.id}\n${senderName} (${senderPhone}) sends ${amountXAF} XAF\nReceiver: ${receiverName} - ${receiverAccount} gets ${amountNGN} NGN @ ${currentRate}\nWaiting for payment. Admin: cvapay.online/admin.html`);
  res.json({success:true,order,payInstructions:{mtnNumber:"681548365", mtnName:"Na Eteh",orangeNumber:"689352097", orangeName:"Solomon Ekene",amount:amountXAF, reference:order.id}});
});
app.post('/notify-sent', (req,res)=>{
  const {orderId, payMethod} = req.body;
  const order = orders.find(o=>o.id===orderId);
  if(!order) return res.status(404).json({error:"Order not found"});
  if(order.status==="payout_sent") return res.status(400).json({error:"Already paid"});
  order.status = "user_claims_sent";
  order.payMethod = payMethod || "MTN MoMo";
  order.sentAt = new Date().toISOString();
  order.declineReason = "";
  console.log(`[⚠️ I HAVE SENT] ${order.id} | ${order.senderName} says they sent ${order.amountXAF} XAF via ${order.payMethod}`);
  sendWhatsApp(`⚠️ URGENT - Verify Payment!\nOrder: ${order.id}\n${order.senderName} (${order.senderPhone}) says they sent ${order.amountXAF} XAF via ${order.payMethod}\nCHECK MoMo / Orange NOW!\nPay: ${order.amountNGN} NGN to ${order.receiverName} - ${order.receiverAccount}\nAdmin: cvapay.online/admin.html`);
  res.json({success:true, order});
});
app.post('/verify-account', async (req,res)=>{
  if(req.body.adminKey!==ADMIN_KEY) return res.status(403).json({error:"Wrong key"});
  const {orderId, account_number, account_bank} = req.body;
  const order = orders.find(o=>o.id===orderId);
  try{
    const r = await axios.post('https://api.flutterwave.com/v3/accounts/resolve',{account_number, account_bank},{headers:{Authorization:`Bearer ${FLW_SECRET}`}});
    const name = r.data?.data?.account_name || "Unknown";
    if(order){ order.verifiedViaFlutterwave=true; order.verifiedName=name; }
    console.log(`[VERIFY ACCOUNT ✅] ${account_number} = ${name}`);
    res.json({success:true, account_name:name, data:[STRIPPED]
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
  if(order.status!=="user_claims_sent" && order.status!=="waiting_payment") return res.status(400).json({error:"Order already processed: "+order.status});
  if(!order.verifiedManually && !order.verifiedViaFlutterwave){ return res.status(400).json({error:"SAFETY BLOCK: Verify account name first! Tap Verify Account or Manual Verify before paying."}); }
  try{
    const r=await axios.post('https://api.flutterwave.com/v3/transfers',{account_bank:order.receiverBankCode,account_number:order.receiverAccount,amount:order.amountNGN,narration:`CvaPay ${order.id}`,currency:"NGN",reference:order.id,debit_currency:"NGN"},{headers:{Authorization:`Bearer ${FLW_SECRET}`}});
    order.status="payout_sent"; order.paidAt=new Date().toISOString();
    console.log(`[PAYOUT SENT ✅] ${order.id} ${order.amountNGN} NGN to ${order.receiverAccount} Receipt: ${order.receiptId}`);
    res.json({success:true,order});
  }catch(e){res.status(500).json({error:"Payout failed",details:e.response?.data||e.message});}
});
app.get('/orders',(req,res)=>{ if(req.query.adminKey!==ADMIN_KEY) return res.status(403).json({error:"Wrong"}); res.json(orders.reverse()); });
app.get('/order/:id', (req,res)=>{
  const o = orders.find(x=>x.id===req.params.id);
  if(!o) return res.status(404).json({error:"Order not found"});
  res.json({id:o.id, receiptId:o.receiptId||"", status:o.status, declineReason:o.declineReason||"", amountXAF:o.amountXAF, amountNGN:o.amountNGN, rate:o.rate, receiverName:o.receiverName, receiverAccount:o.receiverAccount, receiverBankCode:o.receiverBankCode, senderName:o.senderName, senderPhone:o.senderPhone, payMethod:o.payMethod||'', createdAt:o.createdAt, sentAt:o.sentAt||null, paidAt:o.paidAt||null});
});
app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
app.listen(PORT,()=>console.log(`CvaPay on ${PORT}`));