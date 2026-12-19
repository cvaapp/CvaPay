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
const RATE_XAF_TO_NGN = parseFloat(process.env.RATE_XAF_TO_NGN || "2.50");
const ADMIN_KEY = process.env.ADMIN_KEY || "cvapay123";
let orders = []; let users = []; let otps = {};

app.get('/health', (req,res)=>res.json({ok:true}));
app.get('/rate', (req,res)=>res.json({from:"XAF",to:"NGN",rate:RATE_XAF_TO_NGN}));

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
  if(!o || o.code!==code){ console.log(`[VERIFY FAILED] ${phoneEmail} code=${code}`); return res.status(400).json({error:"Wrong code for "+phoneEmail}); }
  users.push({name:o.name, phoneEmail, password:o.password});
  delete otps[phoneEmail];
  console.log(`[VERIFIED ✅] ${o.name} | ${phoneEmail}`);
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
app.post('/create-order', (req,res)=>{
  const {senderName,senderPhone,receiverName,receiverAccount,receiverBankCode,amountXAF}=req.body;
  if(!amountXAF||!receiverAccount||!receiverBankCode) return res.status(400).json({error:"Missing fields"});
  const amountNGN=Math.floor(amountXAF*RATE_XAF_TO_NGN);
  const order={id:"CVA"+Date.now(),senderName,senderPhone,receiverName,receiverAccount,receiverBankCode,amountXAF:Number(amountXAF),amountNGN,rate:RATE_XAF_TO_NGN,fee:0,status:"waiting_payment",createdAt:new Date().toISOString()};
  orders.push(order);
  console.log(`[NEW ORDER 🆕] ${order.id} | ${senderName} (${senderPhone}) sends ${amountXAF} XAF -> ${receiverName} ${receiverAccount} gets ${amountNGN} NGN | Status: waiting_payment`);
  res.json({success:true,order,payInstructions:{
    mtnNumber:"681548365", mtnName:"Na Eteh",
    orangeNumber:"689352097", orangeName:"Solomon Ekene",
    amount:amountXAF, reference:order.id
  }});
});
// NEW: User clicks "I Have Sent" - now REALLY notifies you
app.post('/notify-sent', (req,res)=>{
  const {orderId, payMethod} = req.body;
  const order = orders.find(o=>o.id===orderId);
  if(!order) return res.status(404).json({error:"Order not found"});
  order.status = "user_claims_sent";
  order.payMethod = payMethod || "MTN MoMo";
  order.sentAt = new Date().toISOString();
  console.log(`[⚠️ I HAVE SENT] ${order.id} | ${order.senderName} says they sent ${order.amountXAF} XAF via ${order.payMethod} | CHECK YOUR MoMo NOW | Receiver: ${order.receiverName} ${order.amountNGN} NGN`);
  res.json({success:true, order});
});
app.post('/admin-confirm', async (req,res)=>{
  if(req.body.adminKey!==ADMIN_KEY) return res.status(403).json({error:"Wrong key"});
  const order=orders.find(o=>o.id===req.body.orderId); if(!order) return res.status(404).json({error:"Not found"});
  try{ const r=await axios.post('https://api.flutterwave.com/v3/transfers',{account_bank:order.receiverBankCode,account_number:order.receiverAccount,amount:order.amountNGN,narration:`CvaPay ${order.id}`,currency:"NGN",reference:order.id,debit_currency:"NGN"},{headers:{Authorization:`Bearer ${FLW_SECRET}`}}); order.status="payout_sent"; console.log(`[PAYOUT SENT ✅] ${order.id} ${order.amountNGN} NGN to ${order.receiverAccount}`); res.json({success:true,order}); }catch(e){res.status(500).json({error:"Payout failed",details:e.response?.data||e.message});}
});
app.get('/orders',(req,res)=>{ if(req.query.adminKey!==ADMIN_KEY) return res.status(403).json({error:"Wrong"}); res.json(orders.reverse()); });
app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
app.listen(PORT,()=>console.log(`CvaPay on ${PORT}`));