'use strict';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const STORAGE = {
  zone: 'widgetbar.timezone', country: 'widgetbar.weatherCountry', city: 'widgetbar.weatherCity',
  hidden: 'widgetbar.hiddenWidgets', notes: ['widgetbar.note.1', 'widgetbar.note.2', 'widgetbar.note.3'],
  marketCache: 'widgetbar.iranMarketCache', petName: 'widgetbar.pet.name', petBackground: 'widgetbar.pet.background',
  siteBackground: 'widgetbar.site.background', siteBackgroundMode: 'widgetbar.site.backgroundMode'
};
const DEFAULT_ZONE = 'Asia/Tehran';
const OZ_TO_GRAM = 31.1034768;
let selectedZone = localStorage.getItem(STORAGE.zone) || DEFAULT_ZONE;
let marketData = null;
let geoData = null;
let jalaliCalendarYear = null;
let jalaliCalendarMonth = null;
let serverTimeBase = null;
let serverTimeFetchedAt = 0;
let worldTimeInitialized = false;
let timerDuration = 25 * 60;
let timerRemaining = timerDuration;
let timerInterval = null;
let timerAudioContext = null;
let toastTimer = null;
let calcExpression = '';
let hiddenWidgets = JSON.parse(localStorage.getItem(STORAGE.hidden) || '[]');

const currencyMeta = {
  EUR: {name:'یورو', flag:'🇪🇺'}, GBP:{name:'پوند بریتانیا',flag:'🇬🇧'}, CHF:{name:'فرانک سوئیس',flag:'🇨🇭'},
  TRY:{name:'لیر ترکیه',flag:'🇹🇷'}, AED:{name:'درهم امارات',flag:'🇦🇪'}, JPY:{name:'ین ژاپن',flag:'🇯🇵'}, CAD:{name:'دلار کانادا',flag:'🇨🇦'},
  AUD:{name:'دلار استرالیا',flag:'🇦🇺'}, INR:{name:'روپیه هند',flag:'🇮🇳'}, SAR:{name:'ریال سعودی',flag:'🇸🇦'}, USD:{name:'دلار آمریکا',flag:'🇺🇸'}
};
const weatherCodes = {
  0:['آسمان صاف','☀️'],1:['عمدتاً صاف','🌤️'],2:['کمی ابری','⛅'],3:['ابری','☁️'],
  45:['مه‌آلود','🌫️'],48:['مه یخ‌زده','🌫️'],51:['نم‌نم باران','🌦️'],53:['باران ملایم','🌦️'],55:['باران ریز','🌧️'],
  56:['باران یخ‌زده','🌧️'],57:['باران یخ‌زده','🌧️'],61:['باران ملایم','🌧️'],63:['باران','🌧️'],65:['باران شدید','🌧️'],
  66:['باران یخ‌زده','🌧️'],67:['باران یخ‌زده شدید','🌧️'],71:['برف ملایم','🌨️'],73:['برف','🌨️'],75:['برف شدید','❄️'],77:['دانه‌های برف','🌨️'],
  80:['رگبار پراکنده','🌦️'],81:['رگبار','🌧️'],82:['رگبار شدید','⛈️'],85:['بارش برف','🌨️'],86:['برف شدید','❄️'],
  95:['رعدوبرق','⛈️'],96:['رعدوبرق و تگرگ','⛈️'],99:['طوفان تگرگ','⛈️']
};

function showToast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}
function setConnection(text, ok = true) {
  $('#connectionText').textContent = text;
  const dot = $('.connection-pill i');
  dot.style.background = ok ? '#20c794' : '#f2a13b';
  dot.style.boxShadow = ok ? '0 0 0 4px rgba(32,199,148,.12)' : '0 0 0 4px rgba(242,161,59,.14)';
}
function formatNumber(value, digits = 2, locale = 'fa-IR') {
  if (!Number.isFinite(Number(value))) return '—';
  return new Intl.NumberFormat(locale, {maximumFractionDigits: digits, minimumFractionDigits: 0}).format(Number(value));
}
function formatCurrency(value, currency, digits = 2) {
  if (!Number.isFinite(Number(value))) return '—';
  try { return new Intl.NumberFormat('en-US', {style:'currency',currency,maximumFractionDigits:digits}).format(value); }
  catch { return `${formatNumber(value, digits)} ${currency}`; }
}
function persianDigits(value) { return String(value).replace(/[0-9]/g, d => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]); }
function getParts(date, timeZone, options) {
  return new Intl.DateTimeFormat('en-GB', {timeZone, ...options}).formatToParts(date).reduce((a,p)=>(a[p.type]=p.value,a),{});
}
function offsetLabel(date, zone) {
  try {
    const parts = getParts(date, zone, {timeZoneName:'longOffset'});
    const offset = (parts.timeZoneName || 'GMT').replace('GMT','UTC').replace(/([+-])(\d{2}):(\d{2})/, (_,s,h,m)=>`${s}${persianDigits(h)}:${persianDigits(m)}`);
    return offset === 'UTC' ? 'UTC+۰۰:۰۰' : offset;
  } catch { return 'UTC'; }
}
function authoritativeNow() { return serverTimeBase ? new Date(serverTimeBase + (Date.now() - serverTimeFetchedAt)) : new Date(); }
async function syncWorldTime() {
  try {
    let parsed = NaN;
    try {
      const data = await fetchJSON(`https://timeapi.io/api/Time/current/zone?timeZone=${encodeURIComponent(selectedZone)}`);
      const parsedLocalAsUtc = Date.parse(`${data.dateTime}Z`);
      const offsetSeconds = Number(data.currentUtcOffset?.seconds || 0);
      parsed = parsedLocalAsUtc - offsetSeconds * 1000;
    } catch {
      const fallback = await fetchJSON(`https://worldtimeapi.org/api/timezone/${encodeURIComponent(selectedZone)}`);
      parsed = Number(fallback.unixtime) * 1000;
    }
    if (!Number.isFinite(parsed)) throw new Error('Invalid time');
    serverTimeBase = parsed; serverTimeFetchedAt = Date.now();
    if (!worldTimeInitialized) { setCalendarMonthFromWorldNow(); worldTimeInitialized = true; }
    updateClock(); renderCalendar();
  } catch { /* Keep the last server-synced world time if the service is temporarily unavailable. */ }
}
function updateClock() {
  const now = authoritativeNow();
  try {
    $('#clockTime').textContent = new Intl.DateTimeFormat('fa-IR', {timeZone:selectedZone,hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(now);
    $('#clockDate').textContent = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {timeZone:selectedZone,weekday:'long',year:'numeric',month:'long',day:'numeric'}).format(now);
    const introDate = $('#introDate'); if (introDate) introDate.textContent = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {timeZone:selectedZone,weekday:'long',day:'numeric',month:'long'}).format(now);
    $('#clockOffset').textContent = offsetLabel(now, selectedZone);
  } catch {
    $('#clockTime').textContent = new Intl.DateTimeFormat('fa-IR',{hour:'2-digit',minute:'2-digit',second:'2-digit'}).format(now);
    $('#clockDate').textContent = now.toLocaleDateString('fa-IR');
  }
  const zoneLabel = $('#timezoneSelect')?.selectedOptions?.[0]?.textContent?.split('(')[0]?.trim() || 'منطقه انتخابی';
  $('#clockZoneLabel').textContent = zoneLabel;
}

async function fetchJSON(url, timeout = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {signal:controller.signal, headers:{'Accept':'application/json'}});
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally { clearTimeout(timer); }
}
function storeCache(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} }
function readCache(key) { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; } }
function timeLabel(dateString) {
  if (!dateString) return 'زمان ثبت نامشخص';
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return 'زمان ثبت نامشخص';
  return `به‌روزرسانی ${new Intl.DateTimeFormat('fa-IR',{hour:'2-digit',minute:'2-digit',day:'numeric',month:'short'}).format(date)}`;
}

// Iranian market rates: prices are normalized to Toman (IRT) by NerkhAra.
const MARKET_API = 'https://nerkhara.com/api/v1/latest.json';
const MARKET_REFRESH_MS = 10 * 60 * 1000;
const tomanCurrencyIds = {
  USD:'usd', EUR:'eur', GBP:'gbp', AED:'aed', TRY:'try', CHF:'chf',
  CNY:'cny', JPY:'jpy', CAD:'cad', AUD:'aud', AFN:'afn', INR:'inr',
  SAR:'sar', USDT:'usdt'
};
const displayedCurrencies = [
  {id:'usd',name:'دلار آزاد',flag:'🇺🇸',code:'USD'},
  {id:'eur',name:'یورو',flag:'🇪🇺',code:'EUR'},
  {id:'gbp',name:'پوند',flag:'🇬🇧',code:'GBP'},
  {id:'aed',name:'درهم',flag:'🇦🇪',code:'AED'},
  {id:'try',name:'لیر ترکیه',flag:'🇹🇷',code:'TRY'}
];

function marketItemsMap(payload) {
  const map = {};
  if (Array.isArray(payload?.items)) {
    payload.items.forEach(item => { if (item && item.id) map[item.id] = item; });
  } else if (payload?.item?.id) {
    map[payload.item.id] = payload.item;
  }
  return map;
}
function getTomanPrice(id) {
  if (id === 'IRT') return 1;
  const item = marketData?.items?.[id];
  if (!item) return null;
  const price = Number(item.price);
  if (item.unit === 'IRT' && Number.isFinite(price) && price > 0) return price;
  const localCrypto = Number(item.price_irt);
  if (Number.isFinite(localCrypto) && localCrypto > 0) return localCrypto;
  if (item.unit === 'USDT' && Number.isFinite(price) && price > 0) {
    const usdt = Number(marketData?.items?.usdt?.price);
    if (Number.isFinite(usdt) && usdt > 0) return price * usdt;
  }
  return null;
}
function formatToman(value, digits = 0) {
  return Number.isFinite(Number(value)) ? formatNumber(Math.round(Number(value)), digits) : '—';
}
function marketTimeLabel(value) {
  if (!value) return 'زمان ثبت نامشخص';
  const utc = /Z$|[+-]\d\d:\d\d$/.test(value) ? value : `${value}Z`;
  const date = new Date(utc);
  if (Number.isNaN(date.getTime())) return 'زمان ثبت نامشخص';
  return new Intl.DateTimeFormat('fa-IR',{hour:'2-digit',minute:'2-digit'}).format(date);
}
async function loadIranRates(force = false) {
  const cache = readCache(STORAGE.marketCache);
  if (!force && cache?.items && Date.now() - cache.fetchedAt < 5 * 60 * 1000) {
    marketData = cache;
    renderFx(); renderMetals(); renderConverter();
    return;
  }
  $('#fxUpdated').textContent = 'در حال دریافت قیمت بازار…';
  $('#metalsUpdated').textContent = 'در حال دریافت قیمت‌ها…';
  try {
    const payload = await fetchJSON(`${MARKET_API}?_=${Date.now()}`);
    const items = marketItemsMap(payload);
    if (!Object.keys(items).length) throw new Error('ساختار پاسخ نرخ‌ها قابل تشخیص نیست.');
    marketData = {items, generatedUtc:payload.generated_utc || '', fetchedAt:Date.now()};
    storeCache(STORAGE.marketCache, marketData);
    renderFx(); renderMetals(); renderConverter();
    const isStale = displayedCurrencies.some(entry => items[entry.id]?.stale);
    setConnection(isStale ? 'برخی نرخ‌ها قدیمی‌اند' : 'قیمت‌ها به‌روز شد', !isStale);
  } catch (error) {
    if (cache?.items) {
      marketData = cache;
      renderFx(true); renderMetals(true); renderConverter();
      $('#fxUpdated').textContent = 'اتصال برقرار نشد · داده ذخیره‌شده';
      $('#metalsUpdated').textContent = 'داده ذخیره‌شده · اتصال برقرار نشد';
    } else {
      $('#ratesList').innerHTML = '<div class="empty-state">دریافت قیمت‌ها ممکن نشد؛ اتصال اینترنت را بررسی کن.</div>';
      $('#fxUpdated').textContent = 'خطا در دریافت داده';
      $('#metalsUpdated').textContent = 'قیمت‌ها در دسترس نیستند';
      setConnection('دریافت داده ناموفق بود', false);
    }
  }
}
function renderFx(staleCache = false) {
  if (!marketData?.items) return;
  $('#ratesList').innerHTML = displayedCurrencies.map(entry => {
    const item = marketData.items[entry.id];
    const price = getTomanPrice(entry.id);
    const outdated = Boolean(item?.stale);
    return `<div class="rate-row ${outdated ? 'stale-rate' : ''}"><span class="rate-flag">${entry.flag}</span><div class="rate-name"><strong>${entry.name}</strong><small>${entry.code} · هر واحد</small></div><span class="rate-value">${price == null ? '—' : formatToman(price)}</span></div>`;
  }).join('');
  const timestamps = displayedCurrencies.map(entry => marketData.items[entry.id]?.updated_utc).filter(Boolean).sort();
  const latest = timestamps[timestamps.length - 1] || marketData.generatedUtc;
  const old = staleCache || displayedCurrencies.some(entry => marketData.items[entry.id]?.stale);
  $('#fxUpdated').textContent = `${old ? 'داده ذخیره‌شده/قدیمی · ' : ''}آخرین دریافت ${marketTimeLabel(latest)}`;
}
function renderMetals(staleCache = false) {
  if (!marketData?.items) return;
  const gold = getTomanPrice('gold-18k');
  const silver = getTomanPrice('silver-999');
  const bitcoin = getTomanPrice('btc');
  $('#goldGram').textContent = gold == null ? '—' : formatToman(gold);
  $('#silverGram').textContent = silver == null ? '—' : formatToman(silver);
  $('#bitcoinPrice').textContent = bitcoin == null ? '—' : formatToman(bitcoin);
  $('#goldUnit').textContent = 'هر گرم · تومان';
  $('#silverUnit').textContent = 'هر گرم · تومان';
  $('#bitcoinUnit').textContent = 'تومان';
  const stamps = ['gold-18k','silver-999','btc'].map(id => marketData.items[id]?.updated_utc).filter(Boolean).sort();
  const latest = stamps[stamps.length - 1] || marketData.generatedUtc;
  const outdated = staleCache || ['gold-18k','silver-999','btc'].some(id => marketData.items[id]?.stale);
  $('#metalsUpdated').textContent = `${outdated ? 'داده ذخیره‌شده/قدیمی · ' : ''}آخرین دریافت ${marketTimeLabel(latest)}`;
}
function renderConverter() {
  if (!$('#convertAmount')) return;
  const amount = Number($('#convertAmount').value || 0);
  const from = $('#convertFrom').value, to = $('#convertTo').value;
  const fromToman = getTomanPrice(from === 'IRT' ? 'IRT' : tomanCurrencyIds[from]);
  const toToman = getTomanPrice(to === 'IRT' ? 'IRT' : tomanCurrencyIds[to]);
  if (!Number.isFinite(amount) || fromToman == null || toToman == null || toToman === 0) {
    $('#convertResult').textContent = '—';
    $('#convertRateHint').textContent = 'نرخ این ارز در داده بازار موجود نیست';
    return;
  }
  const rate = fromToman / toToman;
  const result = amount * rate;
  $('#convertResult').textContent = to === 'IRT' ? formatToman(result) : `${formatNumber(result, 5)} ${to}`;
  const toLabel = to === 'IRT' ? 'تومان' : to;
  $('#convertRateHint').textContent = `۱ ${from === 'IRT' ? 'تومان' : from} = ${to === 'IRT' ? formatNumber(fromToman, 0) : formatNumber(rate, 5)} ${toLabel}`;
}

// Weather search and forecast
function countryName(code) {
  const option = [...$('#weatherCountry').options].find(o => o.value === code);
  return option ? option.textContent.replace(/^\S+\s*/, '') : code;
}
async function searchCity() {
  const city = $('#weatherCity').value.trim();
  const country = $('#weatherCountry').value;
  if (city.length < 2) { showToast('نام شهر را حداقل با دو حرف وارد کن.'); return; }
  const resultsBox = $('#cityResults');
  resultsBox.hidden = false;
  resultsBox.innerHTML = '<div class="city-result">در حال جست‌وجوی شهر…</div>';
  try {
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=7&language=fa&format=json&countryCode=${encodeURIComponent(country)}`;
    const data = await fetchJSON(url);
    const results = data.results || [];
    if (!results.length) { resultsBox.innerHTML = '<div class="city-result">شهری پیدا نشد؛ نام شهر یا کشور را بررسی کن.</div>'; return; }
    resultsBox.innerHTML = results.map((item,index) => `<button class="city-result" data-city-index="${index}">${item.name}${item.admin1 ? '، '+item.admin1 : ''} · ${item.country || countryName(country)}</button>`).join('');
    geoData = results;
    $$('.city-result[data-city-index]', resultsBox).forEach(btn => btn.addEventListener('click', () => {
      const item = geoData[Number(btn.dataset.cityIndex)];
      resultsBox.hidden = true;
      $('#weatherCity').value = item.name;
      localStorage.setItem(STORAGE.weatherCountry, country);
      localStorage.setItem(STORAGE.weatherCity, item.name);
      loadWeatherFor(item);
    }));
    if (results.length === 1) {
      const item = results[0]; resultsBox.hidden = true;
      $('#weatherCity').value = item.name;
      localStorage.setItem(STORAGE.weatherCountry,country); localStorage.setItem(STORAGE.weatherCity,item.name);
      loadWeatherFor(item);
    }
  } catch {
    resultsBox.innerHTML = '<div class="city-result">اتصال به سرویس جست‌وجوی شهر ممکن نشد.</div>';
  }
}
async function loadWeatherFor(location) {
  const label = `${location.name}${location.admin1 ? '، '+location.admin1 : ''}، ${location.country || countryName($('#weatherCountry').value)}`;
  $('#weatherPlace').textContent = label;
  $('#weatherUpdated').textContent = 'در حال دریافت وضعیت آب‌وهوا…';
  try {
    const params = new URLSearchParams({latitude:location.latitude,longitude:location.longitude,current:'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,wind_speed_10m',timezone:'auto',forecast_days:'1'});
    const data = await fetchJSON(`https://api.open-meteo.com/v1/forecast?${params}`);
    const c = data.current;
    const condition = weatherCodes[c.weather_code] || ['وضعیت متغیر','🌤️'];
    $('#weatherTemp').textContent = `${persianDigits(Math.round(c.temperature_2m))}°`;
    $('#weatherCondition').textContent = condition[0];
    $('#weatherEmoji').textContent = condition[1];
    $('#weatherHumidity').textContent = `${persianDigits(c.relative_humidity_2m)}٪`;
    $('#weatherWind').textContent = `${persianDigits(Math.round(c.wind_speed_10m))} km/h`;
    $('#weatherFeels').textContent = `${persianDigits(Math.round(c.apparent_temperature))}°`;
    $('#weatherUpdated').textContent = `آخرین دریافت: ${persianDigits((c.time || '').split('T')[1] || '')}`;
    storeCache('widgetbar.weatherCache', {label,location,data,fetchedAt:Date.now()});
  } catch {
    $('#weatherUpdated').textContent = 'دریافت آب‌وهوا ممکن نشد؛ اتصال اینترنت را بررسی کن.';
  }
}
async function loadWeatherFromSaved() {
  const country = localStorage.getItem(STORAGE.weatherCountry) || 'IR';
  const city = localStorage.getItem(STORAGE.weatherCity) || 'تهران';
  $('#weatherCountry').value = country;
  $('#weatherCity').value = city;
  const cache = readCache('widgetbar.weatherCache');
  if (cache && cache.location && Date.now() - cache.fetchedAt < 20 * 60 * 1000) {
    // Use cached coordinates for a quick first paint, then refresh live.
    loadWeatherFor(cache.location);
  } else {
    await searchCity();
  }
}

// Calendar: Persian (Jalali) month, aligned to the selected world time zone.
function jalaliParts(date) {
  const parts = new Intl.DateTimeFormat('en-US-u-ca-persian', {
    timeZone: selectedZone, year:'numeric', month:'numeric', day:'numeric'
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return {year:Number(values.year), month:Number(values.month), day:Number(values.day)};
}
function setCalendarMonthFromWorldNow() {
  const parts = jalaliParts(authoritativeNow());
  jalaliCalendarYear = parts.year;
  jalaliCalendarMonth = parts.month;
}
function shiftJalaliMonth(amount) {
  let year = jalaliCalendarYear, month = jalaliCalendarMonth + amount;
  while (month < 1) { month += 12; year--; }
  while (month > 12) { month -= 12; year++; }
  jalaliCalendarYear = year; jalaliCalendarMonth = month; renderCalendar();
}
function findJalaliMonthStart(year, month) {
  const anchor = authoritativeNow();
  for (let offset=-400; offset<=400; offset++) {
    const candidate = new Date(anchor.getTime() + offset * 86400000);
    const p = jalaliParts(candidate);
    if (p.year === year && p.month === month && p.day === 1) return candidate;
  }
  return anchor;
}
function renderCalendar() {
  if (jalaliCalendarYear == null || jalaliCalendarMonth == null) setCalendarMonthFromWorldNow();
  const first = findJalaliMonthStart(jalaliCalendarYear, jalaliCalendarMonth);
  const nextMonth = jalaliCalendarMonth === 12 ? 1 : jalaliCalendarMonth + 1;
  const nextYear = jalaliCalendarMonth === 12 ? jalaliCalendarYear + 1 : jalaliCalendarYear;
  const nextFirst = findJalaliMonthStart(nextYear, nextMonth);
  const weekdayName = new Intl.DateTimeFormat('en-US', {timeZone:selectedZone, weekday:'short'}).format(first);
  const weekdayMap = {Sun:0,Mon:1,Tue:2,Wed:3,Thu:4,Fri:5,Sat:6};
  const offset = ((weekdayMap[weekdayName] ?? first.getUTCDay()) + 1) % 7; // Saturday first
  const monthDays = Math.round((nextFirst.getTime() - first.getTime()) / 86400000);
  $('#calendarMonth').textContent = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {timeZone:selectedZone, year:'numeric', month:'long'}).format(first);
  const today = jalaliParts(authoritativeNow());
  const cells = [];
  for (let i=0; i<42; i++) {
    const date = new Date(first.getTime() + (i-offset) * 86400000);
    const p = jalaliParts(date);
    const outside = p.year !== jalaliCalendarYear || p.month !== jalaliCalendarMonth;
    const isToday = p.year === today.year && p.month === today.month && p.day === today.day;
    const cls = `${outside ? 'outside ' : ''}${isToday ? 'today' : ''}`.trim();
    cells.push(`<button class="${cls}" type="button" aria-label="${persianDigits(p.day)}">${persianDigits(p.day)}</button>`);
  }
  $('#calendarDays').innerHTML = cells.join('');
  $('#calendarToday').textContent = new Intl.DateTimeFormat('fa-IR-u-ca-persian', {timeZone:selectedZone, day:'numeric', month:'short'}).format(authoritativeNow());
}

// Focus timer
function renderTimer() {
  const min = Math.floor(timerRemaining/60), sec = timerRemaining%60;
  $('#timerDisplay').textContent = `${persianDigits(String(min).padStart(2,'0'))}:${persianDigits(String(sec).padStart(2,'0'))}`;
  const progress = timerDuration ? (timerDuration-timerRemaining)/timerDuration : 0;
  $('#timerRing').style.background = `conic-gradient(#15bc92 ${progress*360}deg,rgba(94,205,178,.15) ${progress*360}deg)`;
}
function stopTimer() { if (timerInterval) clearInterval(timerInterval); timerInterval = null; $('#timerStart').textContent = 'ادامه'; }
function completeTimer() {
  stopTimer(); $('#timerStart').textContent = 'شروع دوباره'; $('#timerHint').textContent = 'زمان به پایان رسید';
  const task = ($('#timerTask').value || 'کار شما').trim();
  showToast(`زمان «${task}» تمام شد.`);
  try { const AudioCtx = window.AudioContext || window.webkitAudioContext; if (AudioCtx) { const ctx = timerAudioContext || new AudioCtx(); [0,0.28,0.56].forEach((delay)=>{ const osc=ctx.createOscillator(), gain=ctx.createGain(); osc.type='sine'; osc.frequency.value=880; gain.gain.setValueAtTime(0.0001,ctx.currentTime+delay); gain.gain.exponentialRampToValueAtTime(0.22,ctx.currentTime+delay+0.02); gain.gain.exponentialRampToValueAtTime(0.0001,ctx.currentTime+delay+0.22); osc.connect(gain); gain.connect(ctx.destination); osc.start(ctx.currentTime+delay); osc.stop(ctx.currentTime+delay+0.24); }); setTimeout(()=>ctx.close(),1200); } } catch {}
  if ('Notification' in window && Notification.permission === 'granted') new Notification('تایمر ویجت‌بار', {body:`زمان «${task}» تمام شد.`});
}
function startTimer() {
  if (timerInterval) { stopTimer(); return; }
  if (timerRemaining <= 0) timerRemaining = timerDuration;
  $('#timerStart').textContent = 'توقف';
  timerInterval = setInterval(() => {
    timerRemaining--;
    renderTimer();
    if (timerRemaining <= 0) completeTimer();
  },1000);
}
function setTimer(minutes) {
  stopTimer(); timerDuration = minutes*60; timerRemaining = timerDuration;
  $('#timerHint').textContent = minutes === 5 ? 'استراحت کوتاه' : 'یک بازه برای تمرکز';
  $('#timerMode').textContent = minutes === 5 ? 'استراحت' : 'تمرکز';
  $$('.timer-presets button').forEach(b=>b.classList.toggle('active',Number(b.dataset.minutes)===minutes));
  $('#timerStart').textContent = 'شروع'; renderTimer();
}

// Calculator - small recursive parser; no eval()/Function() used.
function parseMath(expression) {
  const tokens = expression.match(/\d+(?:\.\d+)?|[()+\-*/]/g) || [];
  if (!tokens.length || tokens.join('') !== expression.replace(/\s+/g,'')) throw new Error('عبارت نامعتبر');
  let pos = 0;
  function expr() { let v = term(); while(tokens[pos]==='+' || tokens[pos]==='-') { const op=tokens[pos++], n=term(); v=op==='+'?v+n:v-n; } return v; }
  function term() { let v = factor(); while(tokens[pos]==='*' || tokens[pos]==='/') { const op=tokens[pos++], n=factor(); if(op==='/' && n===0) throw new Error('تقسیم بر صفر'); v=op==='*'?v*n:v/n; } return v; }
  function factor() {
    if(tokens[pos]==='+'){pos++;return factor();}
    if(tokens[pos]==='-'){pos++;return -factor();}
    if(tokens[pos]==='('){pos++;const v=expr();if(tokens[pos++]!==')')throw new Error('پرانتز ناقص');return v;}
    const token=tokens[pos++]; if(token===undefined || !/^\d+(?:\.\d+)?$/.test(token)) throw new Error('عدد نامعتبر'); return Number(token);
  }
  const answer=expr(); if(pos!==tokens.length || !Number.isFinite(answer)) throw new Error('عبارت نامعتبر'); return answer;
}
function renderCalc(result = null) {
  const display = calcExpression.replace(/[0-9]/g,d=>'۰۱۲۳۴۵۶۷۸۹'[Number(d)]).replaceAll('*','×').replaceAll('/','÷').replaceAll('.','٫');
  $('#calcExpression').textContent = display || '۰';
  if (result !== null) $('#calcResult').textContent = Number.isFinite(result) ? formatNumber(result,8) : 'خطا';
  else $('#calcResult').textContent = calcExpression ? '…' : '۰';
}
function calcKey(key) {
  if (key === 'AC') { calcExpression=''; renderCalc(0); return; }
  if (key === 'back') { calcExpression=calcExpression.slice(0,-1); renderCalc(); return; }
  if (key === '=') { try { const result=parseMath(calcExpression); calcExpression=String(Number(result.toFixed(8))); renderCalc(result); } catch { $('#calcResult').textContent='خطا'; } return; }
  calcExpression += key;
  try { renderCalc(calcExpression && !/[+\-*/.(]$/.test(calcExpression) ? parseMath(calcExpression) : null); } catch { renderCalc(); }
}

// Drag-and-drop widget layout. Order is saved locally and works with mouse and touch.
function saveWidgetOrder() {
  const order = $$('.widget[data-widget]', $('#dashboardGrid')).map(card => card.dataset.widget);
  try { localStorage.setItem(STORAGE.order, JSON.stringify(order)); } catch {}
}
function applyWidgetOrder() {
  let saved = [];
  try { saved = JSON.parse(localStorage.getItem(STORAGE.order) || '[]'); } catch { saved = []; }
  if (!Array.isArray(saved) || !saved.length) return;
  const grid = $('#dashboardGrid');
  const cards = new Map($$('.widget[data-widget]', grid).map(card => [card.dataset.widget, card]));
  const applied = new Set();
  saved.forEach(id => { if (cards.has(id) && !applied.has(id)) { grid.appendChild(cards.get(id)); applied.add(id); } });
  cards.forEach((card, id) => { if (!applied.has(id)) grid.appendChild(card); });
}
function moveWidget(dragged, target, after) {
  if (!dragged || !target || dragged === target) return;
  if (after) target.after(dragged); else target.before(dragged);
}
function addDragHandles() {
  $$('.widget[data-widget]').forEach(card => {
    card.draggable = true;
    const head = $('.widget-head', card);
    if (!head || $('.drag-handle', head)) return;
    const handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'drag-handle';
    handle.textContent = '⠿';
    handle.title = 'برای جابه‌جایی بکش';
    handle.setAttribute('aria-label', `جابه‌جایی ویجت ${card.dataset.widget}`);
    head.appendChild(handle);
  });
}
function initWidgetDragging() {
  const grid = $('#dashboardGrid');
  let mouseCard = null;
  let touchDrag = null;
  grid.addEventListener('dragstart', event => {
    const card = event.target.closest('.widget[data-widget]');
    if (!card || !event.target.closest('.drag-handle')) { event.preventDefault(); return; }
    mouseCard = card;
    card.classList.add('is-dragging');
    if (event.dataTransfer) { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', card.dataset.widget); }
  });
  grid.addEventListener('dragover', event => {
    if (!mouseCard) return;
    event.preventDefault();
    const target = event.target.closest('.widget[data-widget]');
    if (!target || target === mouseCard) return;
    const rect = target.getBoundingClientRect();
    const horizontal = rect.width > rect.height * 1.35;
    const after = horizontal ? event.clientX > rect.left + rect.width / 2 : event.clientY > rect.top + rect.height / 2;
    moveWidget(mouseCard, target, after);
  });
  const finishMouse = () => {
    if (!mouseCard) return;
    mouseCard.classList.remove('is-dragging');
    mouseCard = null;
    saveWidgetOrder();
  };
  grid.addEventListener('drop', event => { if (mouseCard) { event.preventDefault(); finishMouse(); } });
  grid.addEventListener('dragend', finishMouse);

  grid.addEventListener('pointerdown', event => {
    if (event.pointerType === 'mouse') return;
    const handle = event.target.closest('.drag-handle');
    const card = handle?.closest('.widget[data-widget]');
    if (!handle || !card) return;
    event.preventDefault();
    touchDrag = {card, pointerId:event.pointerId, moved:false};
    card.classList.add('is-dragging');
    try { handle.setPointerCapture(event.pointerId); } catch {}
  });
  grid.addEventListener('pointermove', event => {
    if (!touchDrag || touchDrag.pointerId !== event.pointerId) return;
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('.widget[data-widget]');
    if (!target || target === touchDrag.card) return;
    const rect = target.getBoundingClientRect();
    const horizontal = rect.width > rect.height * 1.35;
    const after = horizontal ? event.clientX > rect.left + rect.width / 2 : event.clientY > rect.top + rect.height / 2;
    moveWidget(touchDrag.card, target, after);
    touchDrag.moved = true;
  });
  const finishTouch = event => {
    if (!touchDrag || (event && touchDrag.pointerId !== event.pointerId)) return;
    touchDrag.card.classList.remove('is-dragging');
    if (touchDrag.moved) saveWidgetOrder();
    touchDrag = null;
  };
  grid.addEventListener('pointerup', finishTouch);
  grid.addEventListener('pointercancel', finishTouch);
}

// Modals and widget visibility
function openModal(id) { if (id === 'settingsModal') syncSiteBackgroundControls(); $(`#${id}`).hidden=false; document.body.style.overflow='hidden'; }
function closeModal(id) { $(`#${id}`).hidden=true; if ($$('.modal-backdrop:not([hidden])').length===0) document.body.style.overflow=''; }
function applyWidgetVisibility() {
  $$('.widget[data-widget]').forEach(card=>card.classList.toggle('is-hidden',hiddenWidgets.includes(card.dataset.widget)));
  const old = $('.no-results'); if (old) old.remove();
}
function renderManager() {
  const names = {clock:'ساعت و تاریخ',weather:'آب‌وهوا',calendar:'تقویم',links:'لینک‌های پرکاربرد',timer:'تایمر تمرکز',pet:'حیوان خانگی',calculator:'ماشین‌حساب',markets:'ارز، طلا و رمزارز'};
  $('#managerList').innerHTML = Object.entries(names).map(([id,name])=>`<label class="manager-item"><input type="checkbox" value="${id}" ${hiddenWidgets.includes(id)?'':'checked'}><span>${name}</span></label>`).join('');
}

function initMarketTabs() {
  $$('[data-market-tab]').forEach(button => button.addEventListener('click', () => {
    const key = button.dataset.marketTab;
    $$('[data-market-tab]').forEach(item => item.classList.toggle('active', item === button));
    $$('[data-market-pane]').forEach(panel => { panel.hidden = panel.dataset.marketPane !== key; panel.classList.toggle('active', !panel.hidden); });
  }));
}

/* Interactive pet companion: name and compressed background image persist locally. */
let petX = 48;
let petWanderTimer = null;
let petShowNameTimer = null;
let petFoodTimer = null;
let petMoveFrame = 0;
let petMoveResolve = null;
let petBusy = false;
let petTreatCount = Number(localStorage.getItem('widgetbar.pet.treats') || 0);
function petName() { return localStorage.getItem(STORAGE.petName) || 'پیشی'; }
function updatePetName() {
  const name = petName();
  $('#petNameTooltip').textContent = name;
  $('#petCat').setAttribute('aria-label', name);
}
const PET_FRAMES = {
  idle: ['frame-01.png'],
  walk: ['walk-01.png','walk-02.png','walk-03.png','walk-04.png','walk-05.png','walk-06.png','walk-07.png','walk-08.png'],
  run: ['run-01.png','run-02.png','run-03.png','run-04.png','run-05.png','run-06.png','run-07.png','run-08.png'],
  jump: ['jump-01.png','jump-02.png','jump-03.png','jump-04.png'],
  sit: ['frame-07.png'], sleep: ['frame-12.png'], eat: ['run-02.png','run-04.png','run-06.png','run-08.png']
};
let petFrameRaf = 0;
let petFrameIndex = 0;
let petFrameLastAt = 0;
let petFrameAccumulator = 0;
let petFramePose = 'idle';
let petFramesReady = false;
let petFramesReadyPromise = null;
const petFrameCache = new Map();
// Durations are per displayed frame. Fast enough to show a clear gait cycle,
// while keeping every sprite pose visible instead of skipping frames.
const PET_FRAME_MS = { walk: 62, run: 48, jump: 68, eat: 115 };

// Put every decoded frame in the DOM once. Switching visibility between these
// already-decoded image elements avoids network/decode stalls during animation.
function preloadPetFrames() {
  if (petFramesReadyPromise) return petFramesReadyPromise;
  const stage = $('#petCatFrame');
  const files = [...new Set(Object.values(PET_FRAMES).flat())];
  const loads = files.map(file => new Promise(resolve => {
    const image = new Image();
    image.className = 'pet-frame';
    image.alt = '';
    image.draggable = false;
    image.decoding = 'sync';
    image.dataset.frame = file;
    image.addEventListener('load', async () => {
      try { if (image.decode) await image.decode(); } catch (_) { /* load already succeeded */ }
      resolve(image.naturalWidth > 0);
    }, { once: true });
    image.addEventListener('error', () => resolve(false), { once: true });
    petFrameCache.set(file, image);
    stage.appendChild(image);
    image.src = `assets/cat/${file}`;
    if (image.complete) {
      // Cached local files can be complete before listeners get a chance to run.
      queueMicrotask(async () => {
        if (image.naturalWidth > 0) {
          try { if (image.decode) await image.decode(); } catch (_) {}
          resolve(true);
        } else if (image.complete) resolve(false);
      });
    }
  }));
  petFramesReadyPromise = Promise.all(loads).then(results => {
    const loaded = results.filter(Boolean).length;
    petFramesReady = loaded === files.length;
    if (!petFramesReady) console.warn(`Pet sprites loaded: ${loaded}/${files.length}`);
    showPetFrame(petFramePose);
    return petFramesReady;
  });
  return petFramesReadyPromise;
}
function showPetFrame(pose) {
  const frames = PET_FRAMES[pose] || PET_FRAMES.idle;
  const file = frames[petFrameIndex % frames.length];
  for (const [name, image] of petFrameCache) {
    image.classList.toggle('is-active', name === file);
  }
}
function stopPetFrameAnimation() {
  if (petFrameRaf) cancelAnimationFrame(petFrameRaf);
  petFrameRaf = 0;
  petFrameLastAt = 0;
  petFrameAccumulator = 0;
}
function animatePetFrames(pose) {
  stopPetFrameAnimation();
  petFramePose = pose;
  petFrameIndex = 0;
  showPetFrame(pose);
  const frames = PET_FRAMES[pose] || PET_FRAMES.idle;
  if (frames.length < 2) return;

  const frameDuration = PET_FRAME_MS[pose] || 90;
  const tick = now => {
    if (petFramePose !== pose) return;
    if (!petFrameLastAt) petFrameLastAt = now;
    petFrameAccumulator += Math.min(120, now - petFrameLastAt);
    petFrameLastAt = now;
    let changed = false;
    while (petFrameAccumulator >= frameDuration) {
      petFrameAccumulator -= frameDuration;
      if (pose === 'jump') {
        if (petFrameIndex < frames.length - 1) petFrameIndex++;
      } else {
        petFrameIndex = (petFrameIndex + 1) % frames.length;
      }
      changed = true;
      if (pose === 'jump' && petFrameIndex === frames.length - 1) break;
    }
    if (changed) showPetFrame(pose);
    if (pose !== 'jump' || petFrameIndex < frames.length - 1) {
      petFrameRaf = requestAnimationFrame(tick);
    } else {
      petFrameRaf = 0;
    }
  };
  petFrameRaf = requestAnimationFrame(tick);
}
function showPetName() {
  updatePetName();
  const sceneRect = $('#petInfoPanel').getBoundingClientRect();
  const catRect = $('#petCat').getBoundingClientRect();
  $('#petNameTooltip').style.left = `${catRect.left - sceneRect.left + catRect.width / 2}px`;
  $('#petNameTooltip').style.bottom = `${sceneRect.bottom - catRect.top + 5}px`;
  $('#petNameTooltip').classList.add('visible');
  clearTimeout(petShowNameTimer);
  petShowNameTimer = setTimeout(() => $('#petNameTooltip')?.classList.remove('visible'), 2600);
}
function setPetPose(pose, label, message) {
  const cat = $('#petCat');
  cat.dataset.pose = pose;
  if (pose === 'jump') {
    cat.style.animation = 'none';
    void cat.offsetWidth;
    cat.style.animation = '';
  }
  animatePetFrames(pose);
  $('#petPoseLabel').textContent = label;
  if (message) $('#petMessage').textContent = message;
}
function cancelPetMovement() {
  if (petMoveFrame) cancelAnimationFrame(petMoveFrame);
  petMoveFrame = 0;
  if (petMoveResolve) {
    const resolve = petMoveResolve;
    petMoveResolve = null;
    resolve(false);
  }
  $('#petCat')?.classList.remove('is-moving');
}

// Move continuously from the current rendered position to the destination.
// requestAnimationFrame updates `left` every frame, so the cat never jumps
// directly to the target and the walk/run sprite animation remains visible.
function movePetTo(x, duration = 1.7, direction = 1) {
  cancelPetMovement();
  const cat = $('#petCat');
  const target = Math.max(5, Math.min(95, Number(x) || 0));
  const start = petX;
  const distance = Math.abs(target - start);
  const durationMs = Math.max(260, duration * 1000);
  cat.style.transition = 'none';
  cat.style.transform = `translateX(-50%) scaleX(${direction})`;
  cat.style.left = `${start}%`;
  cat.classList.add('is-moving');

  return new Promise(resolve => {
    petMoveResolve = resolve;
    const startedAt = performance.now();
    const step = now => {
      const raw = Math.min(1, (now - startedAt) / durationMs);
      // Ease in/out gently while advancing in small, continuous increments.
      const eased = raw < .5 ? 2 * raw * raw : 1 - Math.pow(-2 * raw + 2, 2) / 2;
      const current = start + (target - start) * eased;
      cat.style.left = `${current}%`;
      petX = current;

      if (raw < 1) {
        petMoveFrame = requestAnimationFrame(step);
        return;
      }

      cat.style.left = `${target}%`;
      petX = target;
      petMoveFrame = 0;
      cat.classList.remove('is-moving');
      const done = petMoveResolve;
      petMoveResolve = null;
      if (done) done(true);
    };
    petMoveFrame = requestAnimationFrame(step);
  });
}
function schedulePetWander(delay = 1200) {
  clearTimeout(petWanderTimer);
  petWanderTimer = setTimeout(() => {
    if (petBusy) { schedulePetWander(800); return; }
    const next = 17 + Math.random() * 66;
    const delta = next - petX;
    const running = Math.random() < .34;
    const duration = running
      ? Math.max(.85, Math.min(3.0, Math.abs(delta) * .04 + .65))
      : Math.max(1.7, Math.min(4.8, Math.abs(delta) * .075 + 1.1));
    setPetPose(running ? 'run' : 'walk', running ? 'در حال دویدن' : 'در حال قدم‌زدن', `${petName()} دارد اطراف را می‌گردد.`);

    movePetTo(next, duration, delta < 0 ? -1 : 1).then(arrived => {
      if (!arrived || petBusy) return;
      const poses = [
        {pose:'idle', label:'در حال تماشا', message:`${petName()} اطراف را نگاه می‌کند.`, delay:2600 + Math.random() * 2200},
        {pose:'sit', label:'نشسته و آرام', message:`${petName()} با آرامش نشسته است.`, delay:7000 + Math.random() * 5000},
        {pose:'jump', label:'در حال بازی', message:`${petName()} از خوشحالی می‌پرد!`, delay:1700 + Math.random() * 900},
        {pose:'sleep', label:'چرت کوتاه', message:`${petName()} کمی خوابش برده…`, delay:11000 + Math.random() * 7000},
        {pose:'idle', label:'کنجکاو', message:`${petName()} منتظر بازی است.`, delay:2800 + Math.random() * 2000}
      ];
      const pose = poses[Math.floor(Math.random() * poses.length)];
      setPetPose(pose.pose, pose.label, pose.message);
      schedulePetWander(pose.delay);
    });
  }, delay);
}
function petChase(x, y) {
  if (petBusy) return;
  petBusy = true;
  clearTimeout(petWanderTimer);
  clearTimeout(petFoodTimer);
  cancelPetMovement();
  const scene = $('#petInfoPanel');
  const cat = $('#petCat');
  const food = $('#petFood');
  const bounds = scene.getBoundingClientRect();
  const edgeMargin = Math.min(22, (cat.getBoundingClientRect().width / 2 + 3) / bounds.width * 100);
  const targetX = Math.max(edgeMargin, Math.min(100 - edgeMargin, x / bounds.width * 100));
  const delta = targetX - petX;
  const duration = Math.max(.55, Math.min(2.8, Math.abs(delta) * .035 + .48));

  // Food and cat share the bottom rail, matching the supplied reference card.
  food.hidden = false;
  food.style.left = `${targetX}%`;
  food.style.top = 'auto';
  food.style.bottom = '0px';
  cat.style.bottom = '0px';
  setPetPose('run', 'دنبال خوراکی', `${petName()} به سمت خوراکی می‌دود!`);

  movePetTo(targetX, duration, delta < 0 ? -1 : 1).then(arrived => {
    if (!arrived) return;
    setPetPose('eat', 'در حال خوردن', `نوش جان ${petName()}!`);
    petTreatCount += 1;
    localStorage.setItem('widgetbar.pet.treats', String(petTreatCount));
    $('#petTreatCount').textContent = `${persianDigits(petTreatCount)} خوراکی`;
    $('#petHearts')?.classList.add('happy');
    $('.pet-hearts').textContent = '♥ ♥ ♥ ♥ ♥';
    food.hidden = true;
    petFoodTimer = setTimeout(() => {
      setPetPose('sit', 'خوشحال و سیر', `${petName()} از بازی با تو لذت برد!`);
      cat.style.bottom = '0px';
      petBusy = false;
      schedulePetWander(6500 + Math.random() * 2500);
    }, 850);
  });
}
function compressPetImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('خواندن تصویر ناموفق بود.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('تصویر انتخاب‌شده قابل خواندن نیست.'));
      img.onload = () => {
        const maxW = 1280, maxH = 1000;
        const scale = Math.min(1, maxW / img.width, maxH / img.height);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#d7e9ed'; ctx.fillRect(0,0,canvas.width,canvas.height);
        ctx.drawImage(img,0,0,canvas.width,canvas.height);
        resolve(canvas.toDataURL('image/jpeg',.78));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}
function setPetBackground(dataUrl) {
  const scene = $('#petScene');
  scene.style.backgroundImage = dataUrl ? `linear-gradient(180deg,rgba(12,40,58,.04),rgba(10,35,48,.10)),url("${dataUrl}")` : '';
  scene.classList.toggle('has-custom-background', Boolean(dataUrl));
}
function setSiteBackground(dataUrl) {
  if (dataUrl) {
    document.body.style.setProperty('--site-background-image', `url("${dataUrl}")`);
    document.body.classList.add('has-custom-site-background');
  } else {
    document.body.style.removeProperty('--site-background-image');
    document.body.classList.remove('has-custom-site-background');
  }
}
function syncSiteBackgroundControls() {
  const mode = localStorage.getItem(STORAGE.siteBackgroundMode) || 'standard';
  const hasCustom = Boolean(localStorage.getItem(STORAGE.siteBackground));
  $('#siteBgStandard').checked = mode !== 'custom';
  $('#siteBgCustom').checked = mode === 'custom';
  $('#siteBgStatus').textContent = hasCustom ? 'تصویر شخصی در مرورگر ذخیره شده است' : 'یک تصویر از دستگاه انتخاب کن';
  $('#chooseSiteBackground').textContent = hasCustom ? 'تغییر تصویر' : 'انتخاب تصویر';
}
function selectStandardSiteBackground() {
  localStorage.setItem(STORAGE.siteBackgroundMode, 'standard');
  setSiteBackground('');
  syncSiteBackgroundControls();
  showToast('پس‌زمینه استاندارد فعال شد.');
}
function compressSiteBackground(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('خواندن تصویر ناموفق بود.'));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error('تصویر انتخاب‌شده قابل خواندن نیست.'));
      image.onload = () => {
        const maxWidth = 1920, maxHeight = 1200;
        const scale = Math.min(1, maxWidth / image.width, maxHeight / image.height);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        const context = canvas.getContext('2d');
        context.fillStyle = '#d6f5f7';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.76));
      };
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}
function initSiteBackground() {
  const saved = localStorage.getItem(STORAGE.siteBackground);
  const mode = localStorage.getItem(STORAGE.siteBackgroundMode) || 'standard';
  setSiteBackground(mode === 'custom' && saved ? saved : '');
  syncSiteBackgroundControls();
  $('#siteBgStandard').addEventListener('change', event => {
    if (event.target.checked) selectStandardSiteBackground();
  });
  $('#siteBgCustom').addEventListener('change', event => {
    if (!event.target.checked) return;
    const savedImage = localStorage.getItem(STORAGE.siteBackground);
    if (savedImage) {
      localStorage.setItem(STORAGE.siteBackgroundMode, 'custom');
      setSiteBackground(savedImage);
      syncSiteBackgroundControls();
      showToast('پس‌زمینه شخصی فعال شد.');
    } else {
      $('#siteBackgroundInput').click();
    }
  });
  $('#chooseSiteBackground').addEventListener('click', () => $('#siteBackgroundInput').click());
  $('#siteBackgroundInput').addEventListener('change', async event => {
    const file = event.target.files?.[0];
    if (!file) { syncSiteBackgroundControls(); return; }
    if (!file.type.startsWith('image/')) {
      showToast('لطفاً یک فایل تصویری انتخاب کن.');
      syncSiteBackgroundControls();
      event.target.value = '';
      return;
    }
    try {
      const dataUrl = await compressSiteBackground(file);
      localStorage.setItem(STORAGE.siteBackground, dataUrl);
      localStorage.setItem(STORAGE.siteBackgroundMode, 'custom');
      setSiteBackground(dataUrl);
      syncSiteBackgroundControls();
      showToast('پس‌زمینه جدید ذخیره و فعال شد.');
    } catch (error) {
      console.error(error);
      syncSiteBackgroundControls();
      showToast('ذخیره تصویر ناموفق بود؛ تصویر کوچک‌تری انتخاب کن.');
    }
    event.target.value = '';
  });
}

function initPet() {
  updatePetName();
  const savedBackground = localStorage.getItem(STORAGE.petBackground);
  if (savedBackground) setPetBackground(savedBackground);
  petTreatCount = Number(localStorage.getItem('widgetbar.pet.treats') || 0);
  $('#petTreatCount').textContent = `${persianDigits(petTreatCount)} خوراکی`;
  $('#petMenuButton').addEventListener('click', event => {
    event.stopPropagation();
    $('#petMenu').hidden = !$('#petMenu').hidden;
  });
  $('#petRenameButton').addEventListener('click', () => {
    $('#petMenu').hidden = true;
    const answer = prompt('اسم گربه‌ات را وارد کن:', petName());
    if (answer === null) return;
    const name = answer.trim().slice(0,20);
    if (!name) { showToast('اسم گربه نمی‌تواند خالی باشد.'); return; }
    localStorage.setItem(STORAGE.petName,name);
    updatePetName(); showToast(`اسم گربه شد «${name}»`);
  });
  $('#petBackgroundButton').addEventListener('click', () => {
    $('#petMenu').hidden = true;
    $('#petBackgroundInput').click();
  });
  $('#petBackgroundRemoveButton').addEventListener('click', () => {
    localStorage.removeItem(STORAGE.petBackground); setPetBackground(''); $('#petMenu').hidden = true;
    showToast('پس‌زمینه پیش‌فرض برگشت.');
  });
  $('#petBackgroundInput').addEventListener('change', async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) { showToast('لطفاً یک فایل تصویری انتخاب کن.'); return; }
    try {
      const dataUrl = await compressPetImage(file);
      localStorage.setItem(STORAGE.petBackground,dataUrl);
      setPetBackground(dataUrl);
      showToast('پس‌زمینه گربه ذخیره شد.');
    } catch (error) { showToast('ذخیره تصویر ناموفق بود؛ تصویر کوچک‌تری انتخاب کن.'); }
    event.target.value = '';
  });
  $('#petInfoPanel').addEventListener('click', event => {
    if (event.target.closest('.pet-menu-button,.pet-menu,.pet-cat,.pet-play-button')) return;
    const rect = $('#petInfoPanel').getBoundingClientRect();
    petChase(event.clientX - rect.left, event.clientY - rect.top);
  });
  $('#petCat').addEventListener('mouseenter',showPetName);
  $('#petCat').addEventListener('focus',showPetName);
  $('#petCat').addEventListener('click', event => { event.stopPropagation(); showPetName(); });
  $('#petCat').addEventListener('touchstart',showPetName,{passive:true});
  $('#petPlayButton').addEventListener('click', () => {
    const rect = $('#petInfoPanel').getBoundingClientRect();
    petChase(rect.width * (.2 + Math.random() * .6), rect.height * .6);
  });
  document.addEventListener('click', event => {
    if (!event.target.closest('#petMenuButton,#petMenu')) $('#petMenu').hidden = true;
  });
  // Do not start moving until every animation frame is decoded and ready.
  preloadPetFrames().then(ready => {
    if (!ready) showToast('بعضی فریم‌های گربه بارگذاری نشدند؛ صفحه را یک‌بار تازه‌سازی کن.');
    setPetPose('idle', 'در حال تماشا', `${petName()} آماده بازی است.`);
    schedulePetWander(700);
  });
}

function initialize() {
  $('#timezoneSelect').value = selectedZone;
  setCalendarMonthFromWorldNow();
  updateClock(); setInterval(updateClock, 1000); syncWorldTime(); setInterval(syncWorldTime, 60000);
  renderCalendar(); initSiteBackground(); initPet(); initMarketTabs(); renderTimer();
  applyWidgetVisibility(); loadIranRates(); loadWeatherFromSaved();

  $('#settingsBtn').addEventListener('click',()=>openModal('settingsModal'));
  $('#editZoneBtn').addEventListener('click',()=>openModal('settingsModal'));
  $('#saveSettings').addEventListener('click',()=>{
    selectedZone=$('#timezoneSelect').value; localStorage.setItem(STORAGE.zone,selectedZone);
    if ($('#siteBgStandard').checked) localStorage.setItem(STORAGE.siteBackgroundMode, 'standard');
    else if ($('#siteBgCustom').checked && localStorage.getItem(STORAGE.siteBackground)) localStorage.setItem(STORAGE.siteBackgroundMode, 'custom');
    setCalendarMonthFromWorldNow(); syncWorldTime(); updateClock(); renderCalendar();
    closeModal('settingsModal'); showToast('تنظیمات ذخیره شد.');
  });
  $('#manageWidgetsBtn').addEventListener('click',()=>{renderManager();openModal('managerModal');});
  $('#saveWidgets').addEventListener('click',()=>{
    hiddenWidgets=$$('#managerList input:not(:checked)').map(input=>input.value);
    localStorage.setItem(STORAGE.hidden,JSON.stringify(hiddenWidgets));applyWidgetVisibility();closeModal('managerModal');showToast('نمایش ویجت‌ها به‌روزرسانی شد.');
  });
  $('#resetWidgets').addEventListener('click',()=>{$$('#managerList input').forEach(i=>i.checked=true);});
  $$('[data-close]').forEach(btn=>btn.addEventListener('click',()=>closeModal(btn.dataset.close)));
  $$('.modal-backdrop').forEach(backdrop=>backdrop.addEventListener('click',e=>{if(e.target===backdrop)closeModal(backdrop.id);}));
  $('#fullscreenBtn').addEventListener('click',async()=>{try{if(!document.fullscreenElement)await document.documentElement.requestFullscreen();else await document.exitFullscreen();}catch{showToast('تمام‌صفحه در این مرورگر پشتیبانی نمی‌شود.');}});
  $('#fxRefresh').addEventListener('click',()=>loadIranRates(true));
  $('#weatherRefresh').addEventListener('click',()=>searchCity()); $('#citySearchBtn').addEventListener('click',searchCity);
  $('#weatherCity').addEventListener('keydown',e=>{if(e.key==='Enter')searchCity();});
  $('#weatherCountry').addEventListener('change',()=>searchCity());
  $('#prevMonth').addEventListener('click',()=>shiftJalaliMonth(-1));
  $('#nextMonth').addEventListener('click',()=>shiftJalaliMonth(1));
  $$('.timer-presets button').forEach(btn=>btn.addEventListener('click',()=>setTimer(Number(btn.dataset.minutes))));
  $('#timerStart').addEventListener('click',async()=>{
    if ('Notification' in window && Notification.permission === 'default') { try { await Notification.requestPermission(); } catch {} }
    const AudioCtx=window.AudioContext||window.webkitAudioContext;
    if(AudioCtx){try{timerAudioContext=timerAudioContext||new AudioCtx();if(timerAudioContext.state==='suspended')await timerAudioContext.resume();}catch{}}
    startTimer();
  });
  $('#timerReset').addEventListener('click',()=>{stopTimer();timerRemaining=timerDuration;$('#timerHint').textContent='یک بازه برای تمرکز';$('#timerStart').textContent='▷';renderTimer();});
  $('#timerSkip').addEventListener('click',()=>{stopTimer();timerRemaining=0;renderTimer();$('#timerHint').textContent='این بازه رد شد';$('#timerStart').textContent='▷';});
  $$('.key').forEach(btn=>btn.addEventListener('click',()=>calcKey(btn.dataset.key)));
  $('#googleSearchForm').addEventListener('submit',event=>{
    const query=$('#googleQuery').value.trim();
    if(!query){event.preventDefault();$('#googleQuery').focus();return;}
    event.preventDefault();
    const url=`https://www.google.com/search?q=${encodeURIComponent(query)}`;
    window.open(url,'_blank','noopener');
  });
  $('#homeBtn').addEventListener('click',()=>window.scrollTo({top:0,behavior:'smooth'}));
  $('#marketNavBtn').addEventListener('click',()=>$('.markets-widget').scrollIntoView({behavior:'smooth',block:'center'}));
  $('#linksNavBtn').addEventListener('click',()=>$('.quick-links').scrollIntoView({behavior:'smooth',block:'center'}));
  document.addEventListener('keydown',e=>{if(e.key==='Escape')$$('.modal-backdrop:not([hidden])').forEach(m=>closeModal(m.id));});
  setInterval(()=>loadIranRates(true),MARKET_REFRESH_MS);
}

document.addEventListener('DOMContentLoaded', initialize);
