import React,{useEffect,useState} from 'react';
import {createRoot}from'react-dom/client';
import './retina-sign-in.css';

const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;

function App(){
 const [user,setUser]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(true);
 async function api(action,details={},credential=""){
  const headers={'Content-Type':'application/json'};
  if(credential)headers.Authorization=`Bearer ${credential}`;
  const r=await fetch('/api/inventory',{method:'POST',headers,credentials:'same-origin',body:JSON.stringify({action,...details})});
  const d=await r.json();if(!r.ok)throw Error(d.error||'Request failed');return d;
 }
 useEffect(()=>{
  let cancelled=false;
  (async()=>{try{const u=await api('me',{},'');if(!cancelled)setUser(u)}catch(e){if(!cancelled&&e.message!=='Sign in required')setError(e.message)}finally{if(!cancelled)setLoading(false)}})();
  return()=>{cancelled=true};
 },[]);
 useEffect(()=>{
  if(loading||user)return;
  if(!clientId){setError('Missing VITE_GOOGLE_CLIENT_ID');return}
  let cancelled=false;
  const render=()=>{
   if(cancelled||!document.getElementById('google-button'))return;
   window.google.accounts.id.initialize({client_id:clientId,auto_select:false,callback:async ({credential})=>{
    try{const u=await api('me',{},credential);setUser(u);setError('')}
    catch(e){setError(e.message);setUser(null)}
   }});
   window.google.accounts.id.renderButton(document.getElementById('google-button'),{type:'standard',theme:'outline',size:'medium',shape:'pill',text:'signin_with',logo_alignment:'left'});
  };
  if(window.google?.accounts?.id)render();
  else {const script=document.createElement('script');script.src='https://accounts.google.com/gsi/client';script.async=true;script.onload=render;script.onerror=()=>{if(!cancelled)setError('Google sign-in could not load. Please refresh and try again.')};document.head.appendChild(script);return()=>{cancelled=true;script.remove()}}
  return()=>{cancelled=true};
 },[loading,user]);
 useEffect(()=>{
  if(user)window.location.replace('/');
 },[user]);
 return <main className="retina-sign-in">
   <section className="retina-sign-in__content" aria-label="Retina sign in">
     <h1 className="retina-sign-in__brand">retina</h1>
     <div className="retina-sign-in__access">
       {loading ? <p className="retina-sign-in__status" role="status">Restoring your sign-in…</p> :
         user ? <p className="retina-sign-in__status" role="status">Opening Retina…</p> : <div className="retina-sign-in__google" id="google-button"/>}
       {error && <p className="retina-sign-in__error" role="alert">{error}</p>}
     </div>
   </section>
   <p className="retina-sign-in__tagline">Architectural lighting company</p>
 </main>;
}
createRoot(document.getElementById('root')).render(<App/>);
