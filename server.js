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
const MY_FEE = 0.025;

async function calcReceive(amount, from, to){
  try{
    const r = await FLW.get(`/transfers/rates?amount=${amount}&source_currency=${from}&destination_currency=${to}`);
    const marketReceive = amount * r.data.data.rate;
    return Math.floor(marketReceive * (1 - MY_FEE));
  } catch(e){
    const manualRate = from === 'XAF' ? 2.5 : 0.40;
    return Math.floor(amount * manualRate * (1 - MY_FEE));
  }
}

app.get('/api/rate', async (req,res)=>{
  const {amount, from, to} = req.query;
  const youReceive = await calcReceive(Number(amount), from, to);
  res.json({ send:Number(amount), from, to, youReceive, fee: Math.round(Number(amount)*2.5*0.025) });
});

app.post('/api/create-payment', async (req,res)=>{
  const {amount,currency,name,email,phone,to_currency,receiver_bank,receiver_account,receiver_name} = req.body;
  const tx_ref = `CVAPAY-${Date.now()}`;
  try{
    const r = await FLW.post('/payments', {
      tx_ref, amount, currency,
      payment_options: currency === 'XAF' ? 'mobilemoneyfranco' : 'card,banktransfer,ussd',
      redirect_url: 'https://cvapay.onrender.com',
      customer:{email,name,phonenumber:phone},
      customizations:{title:'CvaPay', description:`CvaPay - ${amount} ${currency} to ${to_currency}`},
      meta:{to_currency,receiver_bank,receiver_account,receiver_name,phone}
    });
    res.json({tx_ref, link:r.data.data.link});
  } catch(e){ res.status(500).json({error:e.response?.data||e.message}); }
});

// AUTO-PAYOUT WEBHOOK
app.post('/api/webhook', async (req,res)=>{
  try{
    const data = req.body.data;
    if(data && data.status === 'successful'){
      const verify = await FLW.get(`/transactions/${data.id}/verify`);
      const v = verify.data.data;
      console.log('CvaPay Verified:', v.tx_ref, v.amount, v.currency);
      const to_currency = v.meta?.to_currency || 'NGN';
      const payoutAmount = await calcReceive(v.amount, v.currency, to_currency);

      // Only auto-payout NGN to bank for now (safest)
      if(to_currency === 'NGN'){
        const payout = await FLW.post('/transfers', {
          account_bank: v.meta.receiver_bank,
          account_number: v.meta.receiver_account,
          amount: payoutAmount,
          currency: 'NGN',
          narration: 'CvaPay Exchange',
          reference: v.tx_ref,
          callback_url: 'https://cvapay.onrender.com/api/webhook'
        });
        console.log('CvaPay Payout Sent:', payout.data.data?.reference);
      } else {
        console.log('CvaPay Manual Payout Needed for XAF:', v.tx_ref, payoutAmount);
      }
    }
  } catch(e){ console.log('Webhook Error:', e.response?.data || e.message); }
  res.sendStatus(200);
});

app.listen(process.env.PORT || 3000, ()=>console.log('CvaPay running'));