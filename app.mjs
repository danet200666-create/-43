// Built from the tested ZXC bot Worker and portable Node host. No credentials.
const TITLE = 'ZXC Privat Bot';
const now = () => Math.floor(Date.now() / 1000);
export const escapeHTML = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const html = escapeHTML;
const json = (value, status=200) => new Response(JSON.stringify(value), {status, headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
const button = (text, data) => ({text, callback_data:data});
const keyboard = rows => ({inline_keyboard:rows});
const isDemo = env => env.DEMO_MODE !== 'false';
const one = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).first();
const run = (env, sql, ...args) => env.DB.prepare(sql).bind(...args).run();
const all = async (env, sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results;

export async function telegram(env, method, params={}) {
  const response = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(params), signal:AbortSignal.timeout(8000)
  });
  const body = await response.json();
  if (!body.ok) throw new Error(`telegram_${Number(body.error_code)||response.status}`);
  return body.result;
}
async function send(env, user, text, markup) {
  return telegram(env,'sendMessage',{chat_id:user,text,parse_mode:'HTML',link_preview_options:{is_disabled:true},...(markup ? {reply_markup:markup} : {})});
}
async function owner(env) { return (await one(env,"SELECT value FROM settings WHERE key='owner_id'"))?.value; }
async function requireAdmin(env, user) { if (await owner(env) !== String(user)) throw new Error('admin_only'); }
async function notify(env, text, markup) {
  const admin = await owner(env);
  if (admin) { try { await send(env,admin,text,markup); } catch { console.warn('admin_notification_failed'); } }
}

export async function seed(env) {
  const delivery='✅ Демонстрация покупки завершена.\n\nМатериалы или ссылка на доступ пока не подключены. Деньги не списывались.';
  for (const p of [
    ['private_plus','ZXC Private Plus','Фотографии без цензуры. Всё, что есть в интернете и не только.',250],
    ['private_xxx_plus','ZXC Private XXX Plus','Видео без цензуры. Всё, что есть в интернете и не только.',700]
  ]) await run(env, `INSERT OR IGNORE INTO products(id,title,description,price,delivery,demo_only,display_rub) VALUES (?,?,?,?,?,1,?)`,p[0],p[1],p[2],p[3],delivery,p[3]);
}
async function menu(env,user) {
  await send(env,user,`<b>${html(env.BOT_TITLE||TITLE)}</b>\n\n${isDemo(env)?'🧪 Демо: покупки без списания денег.':'Цифровые товары и доступ. Оплата в Telegram Stars.'}\n\nВыбери действие:`,keyboard([
    [button('🛍 Каталог','catalog')],[button('💼 Продать','sell'),button('📦 Мои покупки','orders')],
    [button('📨 Мои заявки','requests'),button('💬 Поддержка','support')]
  ]));
}
async function catalog(env,user) {
  const rows = await all(env,'SELECT id,title,price,display_rub FROM products WHERE active=1 AND demo_only=? ORDER BY id LIMIT 20',isDemo(env)?1:0);
  await send(env,user,`<b>Каталог</b>\n${isDemo(env)?'Тестовые товары. Деньги не списываются.':'Оплата в Telegram Stars.'}${rows.length?'':'\nТовары пока не добавлены.'}`,
    keyboard([...rows.map(p=>[button(`${p.title.slice(0,45)} · ${isDemo(env)?p.display_rub?p.display_rub+' ₽':'демо':p.price+' ⭐'}`,'p:'+p.id)]),[button('🏠 Меню','menu')]]));
}
async function product(env,user,id) {
  const p = await one(env,'SELECT * FROM products WHERE id=? AND active=1 AND demo_only=?',id,isDemo(env)?1:0);
  if (!p) return send(env,user,'Товар недоступен. Открой каталог заново.');
  await send(env,user,`<b>${html(p.title)}</b>\n\n${html(p.description)}\n\n${isDemo(env)?`${p.display_rub?'Цена по прайсу: <b>'+p.display_rub+' ₽</b>\n':''}🧪 Демонстрация покупки: без списания денег.`:`Цена: <b>${p.price} ⭐</b>`}`,
    keyboard([[button('⭐ Оплата Stars — '+p.price+' ⭐','pay:'+p.id)],...(isDemo(env)?[[button('🧪 Проверить покупку бесплатно','buy:'+p.id)]]:[]),[button('Назад в каталог','catalog')]]));
}
export async function purchase(env,user,id,updateId) {
  const p = await one(env,'SELECT * FROM products WHERE id=? AND active=1 AND demo_only=?',id,isDemo(env)?1:0);
  if (!p) return send(env,user,'Товар недоступен. Открой каталог заново.');
  const orderId = 'ZXC-'+updateId;
  await run(env,`INSERT OR IGNORE INTO orders(id,user_id,product_id,title,amount,mode,status,payload,delivery,created) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    orderId,String(user),id,p.title,p.price,isDemo(env)?'demo':'stars',isDemo(env)?'demo_completed':'created',crypto.randomUUID(),p.delivery,now());
  const order = await one(env,'SELECT * FROM orders WHERE id=? AND user_id=?',orderId,String(user));
  if (!order) throw new Error('order_collision');
  if (order.mode==='demo') {
    await deliver(env,order);
    await notify(env,`🧪 Демо-покупка <b>${html(order.id)}</b>\nТовар: ${html(order.title)}\nПокупатель: <code>${html(user)}</code>\nДеньги не списывались.`);
  } else if (order.status==='created') {
    await telegram(env,'sendInvoice', {chat_id:user,title:order.title.slice(0,32),description:p.description.slice(0,255)||order.title,
      payload:order.payload,currency:'XTR',provider_token:'',prices:[{label:order.title,amount:order.amount}],start_parameter:'order_'+order.id});
  } else if (order.status==='paid') await deliver(env,order);
}
async function deliver(env,order) {
  if (!['demo_completed','paid'].includes(order.status)) throw new Error('not_deliverable');
  await send(env,order.user_id,`${order.mode==='demo'?'🧪 <b>Демо-покупка</b>':'✅ <b>Оплата подтверждена Telegram</b>'}\nЗаказ: <code>${html(order.id)}</code>\n\n${html(order.delivery)}`);
  await run(env,'UPDATE orders SET delivered=1 WHERE id=?',order.id);
}
export async function precheckout(env,query) {
  const row = await one(env,'SELECT * FROM orders WHERE payload=?',query.invoice_payload||'');
  let ok = Boolean(!isDemo(env) && row?.mode==='stars' && String(query.from?.id)===row.user_id && query.currency==='XTR' && query.total_amount===row.amount);
  if (ok) {
    const result=await run(env,"UPDATE orders SET status='checkout',checkout_id=? WHERE id=? AND (status='created' OR (status='checkout' AND checkout_id=?))",query.id,row.id,query.id);
    ok=Number(result.meta?.changes)===1;
  }
  await telegram(env,'answerPreCheckoutQuery',{pre_checkout_query_id:query.id,ok,...(!ok?{error_message:'Заказ недоступен или оплата отключена. Создай новый заказ.'}:{})});
}
export async function payment(env,message) {
  const p=message.successful_payment;
  const user=String(message.from.id);
  const row=await one(env,'SELECT * FROM orders WHERE payload=?',p.invoice_payload);
  const valid=!isDemo(env) && row?.mode==='stars' && row.user_id===user && p.currency==='XTR' && p.total_amount===row.amount;
  await run(env,'INSERT OR IGNORE INTO payment_events VALUES (?,?,?,?,?,?,?)',p.telegram_payment_charge_id,user,p.invoice_payload,p.total_amount,p.currency,valid?'received':'review',now());
  if (!valid || (row.charge_id && row.charge_id!==p.telegram_payment_charge_id)) {
    await run(env,"UPDATE payment_events SET state='review' WHERE charge_id=?",p.telegram_payment_charge_id);
    await notify(env,'⚠️ Получен платёж, который требует ручной проверки. Автовыдача остановлена. Проверь журнал payment_events.');
    return send(env,user,'Платёж требует проверки. Напиши /paysupport, указав номер заказа.');
  }
  await run(env,"UPDATE orders SET status='paid',charge_id=? WHERE id=? AND (charge_id IS NULL OR charge_id=?)",p.telegram_payment_charge_id,row.id,p.telegram_payment_charge_id);
  const paid=await one(env,'SELECT * FROM orders WHERE id=?',row.id);
  if (!paid.delivered) await deliver(env,paid);
}
async function orders(env,user) {
  const rows=await all(env,'SELECT id,title,mode,status,delivered FROM orders WHERE user_id=? ORDER BY created DESC LIMIT 15',String(user));
  await send(env,user,'<b>Мои покупки</b>\n\n'+(rows.length?rows.map(o=>`${html(o.id)} · ${html(o.title)}\n${o.mode==='demo'?'Демонстрация, деньги не списаны':o.status==='paid'?'Оплачено':'Ожидает оплаты'}`).join('\n\n'):'Покупок пока нет.'),
    keyboard([...rows.filter(o=>['demo_completed','paid'].includes(o.status)).slice(0,8).map(o=>[button('Получить '+o.id,'get:'+o.id)]),[button('🏠 Меню','menu')]]));
}
async function flow(env,user,state) {
  await run(env,'INSERT INTO flows VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET state=excluded.state,expires=excluded.expires',String(user),state,now()+900);
}
async function requests(env,user,admin=false) {
  if (admin) await requireAdmin(env,user);
  const rows=admin?await all(env,'SELECT * FROM requests ORDER BY created DESC LIMIT 8'):await all(env,'SELECT * FROM requests WHERE user_id=? ORDER BY created DESC LIMIT 8',String(user));
  for (const r of rows) await send(env,user,`<b>${r.kind==='sale'?'Предложение на продажу':'Обращение'} ${html(r.id)}</b>${admin?'\nПользователь: <code>'+html(r.user_id)+'</code>':''}\n\n${html(r.text)}`);
  if (!rows.length) await send(env,user,'Заявок пока нет.');
}
async function admin(env,user) {
  await requireAdmin(env,user);
  await send(env,user,`<b>Управление ZXC Privat Bot</b>\nРежим: ${isDemo(env)?'демо, без оплаты':'реальные Stars'}\n\n/add — добавить ${isDemo(env)?'тестовый':'цифровой'} товар\n/hide ID — скрыть товар\n/show ID — показать товар\n/products — товары и ID\n/sales — заявки покупателей и продавцов\n\nВыплат продавцам в этой версии нет.`,keyboard([[button('Все заявки','admin_requests')],[button('Каталог','catalog')]]));
}
async function captureText(env,user,text,updateId,state) {
  if (state==='add') {
    await requireAdmin(env,user);
    const parts=text.split('|').map(s=>s.trim());
    if (parts.length!==3 || !parts[0] || parts[0].length>80 || !/^\d{1,6}$/.test(parts[1]) || Number(parts[1])<1 || !parts[2] || parts[2].length>1500)
      return send(env,user,'Формат: название до 80 символов | цена целым числом в ⭐ | текст выдачи до 1500 символов. Пример:\nТестовый файл | 1 | Спасибо! Код: DEMO-123');
    const id='p'+updateId;
    await run(env,'INSERT OR IGNORE INTO products(id,title,description,price,delivery,demo_only,active,display_rub) VALUES (?,?,?,?,?,?,1,?)',id,parts[0],'Цифровой товар. После покупки бот отправит текст выдачи.',Number(parts[1]),parts[2],isDemo(env)?1:0,isDemo(env)?Number(parts[1]):null);
    await send(env,user,`Товар добавлен. ID: <code>${html(id)}</code>${isDemo(env)?'\nЭто демо-товар, он доступен без оплаты.':''}`);
  } else {
    if (text.length<5 || text.length>2000) return send(env,user,'Отправь описание одним сообщением: от 5 до 2000 символов.');
    const existing=await one(env,'SELECT id FROM requests WHERE id=?','R'+updateId);
    const recent=await one(env,'SELECT count(*) AS n FROM requests WHERE user_id=? AND created>?',String(user),now()-86400);
    if (!existing && recent.n>=10) return send(env,user,'Лимит: 10 обращений и предложений в сутки. Попробуй завтра.');
    await run(env,'INSERT OR IGNORE INTO requests VALUES (?,?,?,?,?)','R'+updateId,String(user),state==='sell'?'sale':'support',text,now());
    await send(env,user,`Заявка <code>R${updateId}</code> сохранена.${state==='sell'?' Она поступила на рассмотрение, покупка и выплата не выполнялись.':' Администратор сможет её прочитать.'}`);
    await notify(env,`${state==='sell'?'💼 Предложение на продажу':'💬 Обращение'} <b>R${updateId}</b>\nОт: <code>${html(user)}</code>\n\n${html(text)}`);
  }
  await run(env,'DELETE FROM flows WHERE user_id=?',String(user));
}
export async function handleUpdate(env,update) {
  const q=update.callback_query;
  const m=update.message;
  if (update.pre_checkout_query) return precheckout(env,update.pre_checkout_query);
  const user=q?.from?.id ?? m?.from?.id;
  const chat=q?.message?.chat ?? m?.chat;
  if (!user || chat?.type!=='private' || String(chat.id)!==String(user)) return;
  if (m?.successful_payment) return payment(env,m);
  if (q) {
    try { await telegram(env,'answerCallbackQuery',{callback_query_id:q.id}); } catch { /* old buttons still require ownership checks below */ }
    const [action='',arg='']=(q.data||'').split(':');
    if (action==='menu') return menu(env,user);
    if (action==='catalog') return catalog(env,user);
    if (action==='p') return product(env,user,arg);
    if (action==='pay') {
      if (isDemo(env)) return send(env,user,'Оплата Stars подготовлена, но приём денег пока выключен: материалы или ссылка для выдачи ещё не подключены. Для проверки нажми «Проверить покупку бесплатно».');
      return purchase(env,user,arg,update.update_id);
    }
    if (action==='buy') return purchase(env,user,arg,update.update_id);
    if (action==='orders') return orders(env,user);
    if (action==='get') {
      const order=await one(env,"SELECT * FROM orders WHERE id=? AND user_id=? AND status IN ('paid','demo_completed')",arg,String(user));
      return order?deliver(env,order):send(env,user,'Этот заказ недоступен.');
    }
    if (action==='requests') return requests(env,user);
    if (action==='admin_requests') return requests(env,user,true);
    if (action==='sell' || action==='support') {
      await flow(env,user,action);
      return send(env,user,action==='sell'?'Напиши одним сообщением, какой цифровой товар или доступ хочешь предложить, описание и желаемую цену.\n\nНе отправляй пароли, коды входа или токены. Заявка поступит администратору на рассмотрение.\n\n/cancel — отмена':'Напиши вопрос одним сообщением. Для вопроса об оплате укажи номер заказа.\n\n/cancel — отмена');
    }
    return send(env,user,'Кнопка устарела. Открой /start.');
  }
  const text=(m?.text||'').trim();
  if (!text) return;
  const [raw,...args]=text.split(/\s+/);
  const command=raw.split('@')[0].toLowerCase();
  if (command==='/claim' || (command==='/start' && args[0]?.startsWith('admin_'))) {
    const code=command==='/claim'?args[0]:args[0].slice(6);
    if (!env.CLAIM_CODE || code!==env.CLAIM_CODE) return send(env,user,'Неверный код администратора.');
    await run(env,"INSERT OR IGNORE INTO settings VALUES ('owner_id',?)",String(user));
    if (await owner(env)!==String(user)) return send(env,user,'Администратор уже назначен.');
    return admin(env,user);
  }
  if (command==='/start' || command==='/cancel') { await run(env,'DELETE FROM flows WHERE user_id=?',String(user)); return menu(env,user); }
  if (command==='/catalog') return catalog(env,user);
  if (command==='/orders') return orders(env,user);
  if (command==='/admin') return admin(env,user);
  if (command==='/sales') return requests(env,user,true);
  if (command==='/products') {
    await requireAdmin(env,user);
    const products=await all(env,'SELECT id,title,price,active,demo_only FROM products ORDER BY id LIMIT 12');
    return send(env,user,products.map(p=>`<code>${html(p.id)}</code> · ${html(p.title)} · ${p.price} ⭐ · ${p.active?'виден':'скрыт'} · ${p.demo_only?'демо':'реальный'}`).join('\n')||'Нет товаров.');
  }
  if (command==='/hide' || command==='/show') {
    await requireAdmin(env,user);
    const result=await run(env,'UPDATE products SET active=? WHERE id=?',command==='/show'?1:0,args[0]||'');
    return send(env,user,result.meta?.changes?'Готово.':'Товар не найден.');
  }
  if (command==='/add') {
    await requireAdmin(env,user); await flow(env,user,'add');
    return send(env,user,'Отправь товар одним сообщением:\nНазвание | цена в ⭐ | текст для выдачи\n\nПример:\nТестовый файл | 1 | Спасибо! Твой код: DEMO-123\n\n/cancel — отмена');
  }
  if (command==='/support' || command==='/paysupport' || command==='/sell') {
    await flow(env,user,command==='/sell'?'sell':'support');
    return send(env,user,command==='/sell'?'Опиши цифровой товар и желаемую цену. Не присылай пароли и токены.\n/cancel — отмена':'Напиши вопрос; для вопроса об оплате добавь номер заказа.\n/cancel — отмена');
  }
  if (command==='/terms') return send(env,user,isDemo(env)?'Это демонстрационный бот. Покупки бесплатны, деньги не списываются. Заявки на продажу сохраняются для проверки, выплаты не выполняются.':'Перед оплатой ознакомься с описанием товара. Товар выдаётся после подтверждения оплаты Telegram. Вопросы и запросы возврата: /paysupport.');
  const state=await one(env,'SELECT state FROM flows WHERE user_id=? AND expires>?',String(user),now());
  if (state && !text.startsWith('/')) return captureText(env,user,text,update.update_id,state.state);
  return send(env,user,'Открой /start, чтобы увидеть меню.');
}

function managePage(result='') {
  return new Response(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>ZXC · Управление</title><style>body{font:16px system-ui;background:#101218;color:#eee;max-width:640px;margin:60px auto;padding:20px}input,button{font:inherit;padding:12px;box-sizing:border-box;width:100%;margin:8px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style><h1>ZXC Privat Bot</h1><p>Техническая панель. Для доступа нужен секрет управления.</p><form method="post"><label>Секрет управления<input type="password" name="secret" autocomplete="off" required></label><button name="action" value="probe">Проверить подключение Telegram</button><button name="action" value="activate">Подключить webhook</button></form><pre>${html(result)}</pre></html>`,{headers:{'content-type':'text/html; charset=utf-8','cache-control':'no-store','content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'self'; base-uri 'none'",'x-content-type-options':'nosniff','referrer-policy':'no-referrer'}});
}
const worker = {
  async fetch(request,env) {
    const url=new URL(request.url);
    try {
      if (url.pathname==='/manage') {
        if (request.method==='GET') return managePage();
        if (request.method!=='POST') return json({error:'method'},405);
        const data=await request.formData();
        if (!env.OPS_SECRET || data.get('secret')!==env.OPS_SECRET) return json({error:'forbidden'},403);
        await seed(env);
        const me=await telegram(env,'getMe');
        const info=await telegram(env,'getWebhookInfo');
        if (data.get('action')==='activate') {
          if (info.url && info.url!==url.origin+'/telegram') return managePage('У бота уже установлен другой webhook. Автоматически не меняю его.');
          await telegram(env,'setMyName',{name:env.BOT_TITLE||TITLE});
          await telegram(env,'setMyDescription',{description:'ZXC Privat Bot — цифровые товары и заявки. Сейчас работает тестовый режим без списания денег.'});
          await telegram(env,'setMyCommands',{commands:[{command:'start',description:'Главное меню'},{command:'catalog',description:'Каталог товаров'},{command:'orders',description:'Мои покупки'},{command:'sell',description:'Предложить товар'},{command:'support',description:'Поддержка'},{command:'cancel',description:'Отменить ввод'}]});
          await telegram(env,'setWebhook',{url:url.origin+'/telegram',secret_token:env.WEBHOOK_SECRET,allowed_updates:['message','callback_query','pre_checkout_query'],max_connections:1});
        }
        const current=await telegram(env,'getWebhookInfo');
        return managePage(JSON.stringify({ok:true,username:me.username,name:me.first_name,mode:isDemo(env)?'demo':'stars',webhook:current.url||null,pending:current.pending_update_count,last_error:current.last_error_message||null},null,2));
      }
      if (url.pathname==='/telegram') {
        if (request.method!=='POST') return json({error:'method'},405);
        if (!env.WEBHOOK_SECRET || request.headers.get('X-Telegram-Bot-Api-Secret-Token')!==env.WEBHOOK_SECRET) return json({error:'forbidden'},403);
        if (Number(request.headers.get('content-length')||0)>262144) return json({error:'size'},413);
        const raw=await request.text();
        if (raw.length>262144) return json({error:'size'},413);
        let update;try{update=JSON.parse(raw);}catch{return json({error:'json'},400);}
        if (!Number.isSafeInteger(update?.update_id) || update.update_id<0) return json({error:'update'},400);
        const done=await one(env,'SELECT done FROM updates WHERE id=?',update.update_id);
        if (done?.done) return json({ok:true});
        await run(env,'INSERT OR IGNORE INTO updates VALUES (?,0,?)',update.update_id,now());
        try { await handleUpdate(env,update); }
        catch(error) {
          if (error.message==='admin_only') {
            const user=update.message?.from?.id||update.callback_query?.from?.id;
            if (user) await send(env,user,'Эта функция доступна только администратору.');
          } else if (['telegram_400','telegram_403'].includes(error.message)) console.warn('telegram_permanent_delivery_error');
          else throw error;
        }
        await run(env,'UPDATE updates SET done=1 WHERE id=?',update.update_id);
        await run(env,'DELETE FROM updates WHERE created<?',now()-604800);
        return json({ok:true});
      }
      if (request.method==='GET' && (url.pathname==='/'||url.pathname==='/health')) return json({service:TITLE,mode:isDemo(env)?'demo':'stars',status:'ready'});
      return json({error:'not_found'},404);
    } catch(error) {
      console.error('bot_request_failed',String(error.message).match(/^telegram_\d+$/)?.[0]||error.name||'Error');
      return json({error:'temporary_failure'},503);
    }
  }
};

const migrations={"0000_bot": "CREATE TABLE settings (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);\n--> statement-breakpoint\nCREATE TABLE products (id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL, price INTEGER NOT NULL CHECK(price>0), delivery TEXT NOT NULL, demo_only INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1);\n--> statement-breakpoint\nCREATE TABLE orders (id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL, product_id TEXT NOT NULL, title TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>0), mode TEXT NOT NULL CHECK(mode IN ('demo','stars')), status TEXT NOT NULL CHECK(status IN ('created','checkout','paid','demo_completed','review')), payload TEXT UNIQUE NOT NULL, delivery TEXT NOT NULL, charge_id TEXT UNIQUE, checkout_id TEXT, created INTEGER NOT NULL, delivered INTEGER NOT NULL DEFAULT 0);\n--> statement-breakpoint\nCREATE INDEX orders_user ON orders(user_id, created);\n--> statement-breakpoint\nCREATE TABLE requests (id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, created INTEGER NOT NULL);\n--> statement-breakpoint\nCREATE INDEX requests_user ON requests(user_id, created);\n--> statement-breakpoint\nCREATE TABLE flows (user_id TEXT PRIMARY KEY NOT NULL, state TEXT NOT NULL, expires INTEGER NOT NULL);\n--> statement-breakpoint\nCREATE TABLE updates (id INTEGER PRIMARY KEY NOT NULL, done INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);\n--> statement-breakpoint\nCREATE TABLE payment_events (charge_id TEXT PRIMARY KEY NOT NULL, user_id TEXT NOT NULL, payload TEXT NOT NULL, amount INTEGER NOT NULL, currency TEXT NOT NULL, state TEXT NOT NULL, created INTEGER NOT NULL);\n", "0001_ruble_display": "ALTER TABLE products ADD COLUMN display_rub INTEGER CHECK(display_rub>0);\n"};
// Portable Node host for a short demo on a free web service.
// Its local SQLite file is ephemeral on free hosts; use D1 for durable hosting.
import http from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,mkdirSync} from 'node:fs';
import path from 'node:path';


const dbPath=process.env.DATABASE_PATH||path.resolve('runtime/bot.sqlite');
mkdirSync(path.dirname(dbPath),{recursive:true});
const db=new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY)');
for (const name of ['0000_bot','0001_ruble_display']) {
  if (!db.prepare('SELECT name FROM schema_migrations WHERE name=?').get(name)) {
    db.exec('BEGIN');
    try {
      db.exec(migrations[name].replaceAll('--> statement-breakpoint',''));
      db.prepare('INSERT INTO schema_migrations VALUES (?)').run(name);db.exec('COMMIT');
    } catch(error) {db.exec('ROLLBACK');throw error;}
  }
}
const DB={prepare(query){let args=[];return {
  bind(...values){args=values;return this;},
  async first(){return db.prepare(query).get(...args)||null;},
  async all(){return {results:db.prepare(query).all(...args)};},
  async run(){const result=db.prepare(query).run(...args);return {meta:{changes:Number(result.changes)}};}
};}};
const env={...process.env,DB,DEMO_MODE:'true'}; // A free ephemeral host must not accept real payments.
const server=http.createServer(async(req,res)=>{
  try {
    let size=0;const chunks=[];
    for await(const chunk of req){size+=chunk.length;if(size>262144){res.writeHead(413);res.end('Request too large');return;}chunks.push(chunk);}
    const base=process.env.PUBLIC_BASE_URL||`${req.headers['x-forwarded-proto']==='https'?'https':'http'}://${req.headers.host}`;
    const request=new Request(new URL(req.url,base),{method:req.method,headers:req.headers,...(['GET','HEAD'].includes(req.method)?{}:{body:Buffer.concat(chunks)})});
    const response=await worker.fetch(request,env);
    res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
  }catch{console.error('http_request_failed');res.writeHead(503);res.end('Temporary error');}
});
server.listen(process.env.PORT===undefined?3000:Number(process.env.PORT),'0.0.0.0',()=>console.log('ZXC test bot server ready:'+server.address().port));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.close(()=>{db.close();process.exit(0);}));
