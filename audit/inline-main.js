
'use strict';

const CFG={
 endpoint:'https://fra.cloud.appwrite.io/v1',
 project:'6b07ab18000a7a4b0bcc',
 database:'6b07af6f000798319ab0',
 rooms:'6b07af9d00191c9f315e',
 players:'6b07b22000258b36e472',
 roles:'6b07b38700091cb0fcbe',
 messages:'6b07b4dd003d807c28e1',
 votes:'6b0b64e800311c669e35',
 roleFunction:'6b07d13e00207f50c75c',
 socialFunction:'6b0b696b002dfb2ad572'
};

let client,account,db,functions,storage,sdkError='';
try{
 if(!window.Appwrite)throw new Error('کتابخانه Appwrite بارگذاری نشده است.');
 client=new Appwrite.Client().setEndpoint(CFG.endpoint).setProject(CFG.project);

account=new Appwrite.Account(client);
db=new Appwrite.TablesDB(client);
functions=new Appwrite.Functions(client);
storage=new Appwrite.Storage(client);

}catch(e){sdkError=e.message;console.error(e)}
let userId='',userName='',currentRoom='',currentHost='',myPlayerRow='',savedAvatarRef='';
let roomPlayers=[],ready=false,currentPhase='lobby',currentSpeakerId='',currentDefenseTargetId='',myRole='',hasNightWeapon=false;
let isModerator=false,isPaused=false;
let refreshInterval=null,timerInterval=null,secondsLeft=60;
let lobbyExpiryInterval=null,currentRoomCreatedAt=0,currentRoomDocumentId='';
const lobbyCountdownIntervals=[];
const ROOM_LOBBY_TIMEOUT_MS=30*60*1000;
let advancingPhase=false,refreshing=false,lastPhase='';
let narratorSnapshot=null,narratorBusy=false;
let narratorVotePhase='',narratorVoteCount=0;
let voiceRoomClient=null,voiceConnecting=false,voiceCanPublish=false;
let voiceRoomCode='',voiceSpeakerId='',pttHeld=false,pttStarting=false,voiceGeneration=0;
const $=id=>document.getElementById(id);

const AVATAR_BUCKET = '6b0e0531001ffb14b30e';

const PRESET_AVATARS = {
  king:{emoji:'👑',label:'رئیس مافیا'},
  boss:{emoji:'🕴️',label:'دون مافیا'},
  queen:{emoji:'👑',label:'ملکه مافیا'},
  donna:{emoji:'♛',label:'بانوی مافیا'}
};

function mafiaAvatarArtwork(key) {
  const portraits = {
    king:'https://easy-peasy.ai/cdn-cgi/image/quality%3D95%2Cformat%3Dauto%2Cwidth%3D800/https%3A/media.easy-peasy.ai/f355a3a2-fc53-4c3b-85cb-8d8e5857e09d/48471f65-594b-4b2d-801c-7a38c2ff51bf.webp',
    boss:'https://i.pinimg.com/originals/86/af/b2/86afb22c1ae47a9af5f06917e4443117.jpg',
    queen:'https://pixu.ai/pixu/images/stock/__lz/lzea7694.jpg',
    donna:'https://cdn.prompthero.com/n8x7cti15h0cgex43flwcg7zi4nd-flux-flux-11-pro-styleempire-black-and-white-film-stock-high-contrast-full-body-movie-clip-of-the-most-beautiful-detective-woman-in-the.jpg'
  };
  return portraits[key] || portraits.king;
}

function makeMafiaAvatarImage(key,alt){const img=document.createElement('img');img.src=mafiaAvatarArtwork(key);img.alt=alt||'آواتار مافیایی';img.loading='lazy';img.classList.add('mafia-avatar-animated');return img;}
// نمایش عکس یا آواتار بازیکن
function renderPlayerAvatar(element, avatarRef, fallback) {
  if (!element) return;

  element.replaceChildren();

  const ref = String(avatarRef || '');

  if (ref.startsWith('preset:')) {
    const key=ref.slice(7),preset=PRESET_AVATARS[key];
    if(preset) element.appendChild(makeMafiaAvatarImage(key,preset.label));
    else element.textContent=fallback||'♟';
    return;
  }

  if (!ref || !storage) {
    element.textContent = fallback || '♟';
    return;
  }

  try {
    const url = storage.getFileView({
      bucketId: AVATAR_BUCKET,
      fileId: ref
    });

    const img = document.createElement('img');
    img.alt = 'عکس پروفایل';
    img.loading = 'lazy';
    img.src = String(url);

    img.onerror = () => {
      element.replaceChildren();
      element.textContent = fallback || '♟';
    };

    element.replaceChildren(img);

  } catch (error) {
    console.error('Avatar display error:', error);
    element.textContent = fallback || '♟';
  }
}

// انتخاب آواتار آماده

async function savePresetAvatar(key) {
  try {
    requireSdk();

    if (!userId) {
      throw new Error('ابتدا وارد حساب شو.');
    }

    if (!PRESET_AVATARS[key]) {
      throw new Error('آواتار معتبر نیست.');
    }

    const avatarRef = 'preset:' + key;

    // ذخیره آواتار در حساب کاربر
    await saveAvatarToAccount(avatarRef);
renderPlayerAvatar(
  $('profileAvatarPreview'),
  avatarRef,
  '♟'
);
    // اگر داخل اتاق هستیم، آواتار بازیکن را هم به‌روز کن
    if (myPlayerRow) {
      await db.updateRow({
        databaseId: CFG.database,
        tableId: CFG.players,
        rowId: myPlayerRow,
        data: {
          avatarFileId: avatarRef
        }
      });
    }

    const panel = $('presetAvatarPanel');
    if (panel) panel.hidden = true;

    say('آواتار در حساب کاربری ذخیره شد.');

    if (myPlayerRow) {
      await refreshPlayers();
    }

  } catch (error) {
    console.error('Save preset avatar:', error);
    say('ذخیره آواتار ناموفق بود: ' + error.message);
  }
}




// باز و بسته کردن فهرست آواتارها
function togglePresetAvatarPicker() {
  const panel = $('presetAvatarPanel');
  if (!panel) return;

  if (panel.dataset.built !== 'yes') {
    Object.entries(PRESET_AVATARS).forEach(([key, item]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'preset-avatar-option';

      const icon=makeMafiaAvatarImage(key,item.label);
      icon.classList.add('mafia-avatar-art');
      const label=document.createElement('small');
      label.textContent=item.label;
      button.append(icon,label);
      button.addEventListener('click', () => savePresetAvatar(key));

      panel.appendChild(button);
    });

    panel.dataset.built = 'yes';
  }

  panel.hidden = !panel.hidden;
}

// آپلود عکس شخصی


async function uploadPlayerAvatar(file) {
  if (!file) return;

  const profileMessage = $('profileMessage');

  try {
    requireSdk();

    if (!userId) {
      throw new Error('ابتدا وارد حساب کاربری شو.');
    }

    // بررسی فرمت عکس
    const allowedTypes = [
      'image/jpeg',
      'image/png',
      'image/webp'
    ];

    if (!allowedTypes.includes(file.type)) {
      throw new Error('فقط عکس JPG، PNG یا WEBP مجاز است.');
    }

    // حداکثر حجم ۵ مگابایت
    if (file.size > 5 * 1024 * 1024) {
      throw new Error('حجم عکس باید کمتر از ۵ مگابایت باشد.');
    }

    if (profileMessage) {
      profileMessage.textContent = 'در حال آپلود عکس...';
    }

    // آپلود عکس در Appwrite Storage
    const uploaded = await storage.createFile({
      bucketId: AVATAR_BUCKET,
      fileId: Appwrite.ID.unique(),
      file,
      permissions: [
        Appwrite.Permission.read(Appwrite.Role.any()),
        Appwrite.Permission.update(Appwrite.Role.user(userId)),
        Appwrite.Permission.delete(Appwrite.Role.user(userId))
      ]
    });

    const avatarRef = uploaded.$id;

    // ذخیره عکس در حساب کاربری
    await saveAvatarToAccount(avatarRef);

    // اگر بازیکن داخل اتاق است، عکس اتاق هم به‌روزرسانی شود
    if (myPlayerRow) {
      await db.updateRow({
        databaseId: CFG.database,
        tableId: CFG.players,
        rowId: myPlayerRow,
        data: {
          avatarFileId: avatarRef
        }
      });
    }

    // نمایش عکس جدید در پروفایل
    const preview = $('profileAvatarPreview');

    if (preview) {
      await renderPlayerAvatar(
        preview,
        avatarRef,
        '♟'
      );
    }

    // بستن انتخاب آواتار آماده
    const panel = $('presetAvatarPanel');

    if (panel) {
      panel.hidden = true;
    }

    if (profileMessage) {
      profileMessage.textContent =
        'عکس پروفایل با موفقیت ذخیره شد.';
    } else {
      say('عکس پروفایل با موفقیت ذخیره شد.');
    }

    // به‌روزرسانی بازیکنان اتاق
    if (myPlayerRow) {
      await refreshPlayers();
    }

  } catch (error) {
    console.error('Avatar upload error:', error);

    const message =
      'آپلود عکس ناموفق بود: ' +
      (error?.message || 'خطای نامشخص');

    if (profileMessage) {
      profileMessage.textContent = message;
    } else {
      say(message);
    }
  }
}



function choosePlayerAvatar() {
  $('avatarFileInput')?.click();
}
function chooseProfileAvatar() {
  $('profileAvatarFileInput')?.click();
}
// ذخیره و بازیابی آواتار از حساب کاربر
async function loadSavedAvatar(fallbackRef = '') {
  let prefs = {};
  try {
    const result = await account.getPrefs();
    prefs = result?.prefs && typeof result.prefs === 'object'
      ? result.prefs
      : (result || {});
  } catch (error) {
    console.warn('Load saved avatar:', error);
  }

  // پروفایل‌های قدیمی/مهمان avatarFileId نداشتند و از playerAvatarRef استفاده می‌کردند.
  const storedRef = prefs.avatarFileId || prefs.playerAvatarRef ||
    localStorage.getItem('mafiaManGuestAvatar') || fallbackRef || '';
  savedAvatarRef = String(storedRef);

  const storedName = prefs.playerName ||
    localStorage.getItem('mafiaManGuestName') || userName || '';
  if (storedName) {
    userName = String(storedName);
    if ($('menuPlayerName')) $('menuPlayerName').textContent = userName;
    if ($('userLabel')) $('userLabel').textContent = 'بازیکن: ' + userName;
  }

  renderPlayerAvatar($('menuAvatar'), savedAvatarRef, '♟');
}

async function saveAvatarToAccount(ref) {
  const currentPrefs = await account.getPrefs();
  const prefs = currentPrefs && typeof currentPrefs === 'object'
    ? currentPrefs
    : {};

  await account.updatePrefs({
    prefs: {
      ...prefs,
      avatarFileId: String(ref || '')
    }
  });

  savedAvatarRef = String(ref || '');
  renderPlayerAvatar($('menuAvatar'), savedAvatarRef, '♟');
}

const ROLE_NAMES={
 godfather:'پدرخوانده',mafia:'مافیا',independent:'مستقل',
 citizen:'شهروند',doctor:'دکتر',detective:'کارآگاه',
 negotiator:'مذاکره‌کننده',sniper:'تک‌تیرانداز',
 journalist:'خبرنگار',armored:'زره‌پوش',
 nato:'ناتو',hostage_taker:'گروگان‌گیر',
 commando:'تکاور',guard:'نگهبان',gunner:'تفنگدار',
 recruited_mafia:'مافیای جذب‌شده',jack:'جک',nostradamus:'نوستراداموس'
};

const ROLE_HELP={
 godfather:'رهبر گروه مافیا؛ در استعلام کارآگاه ممکن است شهروند شناخته شود.',
 mafia:'عضو گروه مافیا؛ در عملیات شب با گروه خود همکاری می‌کند.',
 negotiator:'پس از حذف یکی از اعضای مافیا، امکان جذب یک شهروند واجد شرایط را دارد.',
 sniper:'دارای شلیک محدود؛ هدف را با دقت انتخاب کن.',
 journalist:'با توانایی خبری می‌تواند وضعیت جذب‌شدن یک بازیکن را بررسی کند.',
 armored:'در برابر نخستین حمله کشنده زره دارد؛ جزئیات اجرا وابسته به موتور بازی است.',
 nato:'توانایی حدس نقش ویژه دارد؛ نقش موردنظر باید در درخواست انتخاب شود.',
 hostage_taker:'توانایی گروگان‌گیری و محدودکردن عملیات یک نقش را دارد.',
 commando:'در صورت حمله مافیا ممکن است واکنش دفاعی ویژه داشته باشد.',
 guard:'توانایی محافظت از بازیکن را دارد.',
 gunner:'توانایی توزیع سلاح ویژه دارد.',
 doctor:'می‌تواند از یک بازیکن در برابر حمله محافظت کند.',
 detective:'می‌تواند هویت گروهی یک بازیکن را بررسی کند.',
 citizen:'عضو شهروندان؛ در رأی‌گیری و گفتگو نقش دارد.',
 independent:'نقش مستقل با شرایط پیروزی جداگانه.',
 jack:'جک؛ نقش مستقل که برای پیروزی مستقل رقابت می‌کند.',
 nostradamus:'نوستراداموس؛ پیشگوی جبهه شهروندان که با تحلیل نشانه‌ها و روند رأی‌ها به شهر کمک می‌کند.'
};

function requireSdk(){
 if(sdkError)throw new Error(sdkError);
 if(!account||!db||!functions)throw new Error('اتصال Appwrite برقرار نیست.');
}
function say(m){$('message').textContent=m||''}
function authSay(m){
 const el=$('authMessage');
 if(!el)return;
 el.textContent=m||'';
 el.setAttribute('role','alert');
 el.setAttribute('aria-live','polite');
 el.style.display=m?'block':'none';
 el.style.color=m?'#f0c878':'';
}
  

async function syncAdminMenuVisibility(){
  const button = document.getElementById('adminMenuButton');
  if (!button) return;
  button.hidden = true;
  button.classList.add('hidden');
  if (!userId) return;
  try {
    const access = await callSocial('checkOfficialModerator');
    const isOwner = access?.authorized === true && access?.isOwner === true;
    button.hidden = !isOwner;
    button.classList.toggle('hidden', !isOwner);
  } catch (error) {
    console.warn('Admin menu visibility check failed:', error);
  }
}

// انتقال یکپارچه از ثبت‌نام/ورود به محیط بازی
function showMainGameScreen(){
  const welcome=$('welcome');
  const app=$('app');
  if(welcome){
    welcome.classList.add('hidden');
    welcome.hidden=true;
    welcome.style.setProperty('display','none','important');
    welcome.setAttribute('aria-hidden','true');
  }
  if(app){
    app.hidden=false;
    app.classList.remove('hidden');
    app.removeAttribute('aria-hidden');
  }
  $('mainMenu')?.classList.remove('hidden');
  $('entry')?.classList.add('hidden');
  $('game')?.classList.add('hidden');
}

async function guestLogin() {
  const button = $('emailMode')?.querySelector('button[onclick="guestLogin()"]');

  if (button?.disabled) return;

  const oldLabel = button?.textContent || 'ورود به‌عنوان مهمان';

  try {
    if (button) {
      button.disabled = true;
      button.textContent = 'در حال ورود...';
    }

    authSay('در حال اتصال به سرور...');
    requireSdk();

    let currentUser;

    try {
      currentUser = await account.get();
    } catch (error) {
      authSay('در حال ساخت حساب مهمان...');

      await account.createAnonymousSession();
      currentUser = await account.get();
    }

    if (!currentUser || !currentUser.$id) {
      throw new Error('حساب مهمان ساخته نشد.');
    }

    userId = currentUser.$id;
    await syncAdminMenuVisibility();

    authSay('در حال بررسی اطلاعات بازیکن...');

    const profile = await saveRequiredProfile();

    userName = profile.name;

    authSay('ورود موفق بود؛ در حال باز کردن بازی...');

    // ورود به برنامه حتی اگر دریافت فهرست اتاق‌ها با خطا مواجه شود
    showMainGameScreen();

    if ($('userLabel')) $('userLabel').textContent = 'بازیکن: ' + userName;
    if ($('menuPlayerName')) $('menuPlayerName').textContent = userName;

    $('mainMenu').classList.remove('hidden');
    $('entry').classList.add('hidden');
    $('game').classList.add('hidden');

    try {
      await loadSavedAvatar();
    } catch (error) {
      console.warn('Avatar load error:', error);
    }

    try {
      await loadPublicRooms();
    } catch (error) {
      console.warn('Public rooms load error:', error);
    }

    authSay('');

  } catch (error) {
    console.error('Guest login error:', error);

    authSay(
      error?.message ||
      'ورود مهمان ناموفق بود. دوباره تلاش کن.'
    );

  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = oldLabel;
    }
  }
}



function toggleGuestAvatarPicker(){
  const panel=$('guestPresetAvatarPanel');
  if(!panel)return;
  if(panel.dataset.built!=='yes'){
    Object.entries(PRESET_AVATARS).forEach(([key,item])=>{
      const button=document.createElement('button');
      button.type='button';button.className='preset-avatar-option';
      button.dataset.avatar=key;
      const icon=makeMafiaAvatarImage(key,item.label);icon.classList.add('mafia-avatar-art');
      const label=document.createElement('small');label.textContent=item.label;
      button.append(icon,label);
      button.addEventListener('click',()=>selectGuestAvatar(key));
      panel.appendChild(button);
    });
    panel.dataset.built='yes';
  }
  panel.hidden=!panel.hidden;
}
function selectGuestAvatar(key){
  const item=PRESET_AVATARS[key];
  if(!item)return;
  savedAvatarRef='preset:'+key;
  localStorage.setItem('mafiaManGuestAvatar',savedAvatarRef);
  const preview=$('guestAvatarPreview');
  if(preview)renderPlayerAvatar(preview,'preset:'+key,'♟');
  document.querySelectorAll('#guestPresetAvatarPanel .preset-avatar-option').forEach(b=>b.classList.toggle('selected',b.dataset.avatar===key));
  const panel=$('guestPresetAvatarPanel');if(panel)panel.hidden=true;
}

async function saveRequiredProfile(options = {}) {
  const requireDemographics = options.requireDemographics !== false;
  const nameInput = $('welcomeName');
  const ageInput = $('playerAge');
  const genderInput = $('playerGender');

  let oldPrefs = {};
  try {
    oldPrefs = await account.getPrefs();
    if (oldPrefs?.prefs && typeof oldPrefs.prefs === 'object') oldPrefs = oldPrefs.prefs;
  } catch (error) {
    console.warn('Reading profile preferences failed:', error);
  }

  const name = nameInput?.value.trim() || oldPrefs?.playerName ||
    localStorage.getItem('mafiaManGuestName') || userName || '';
  const ageText = ageInput?.value.trim() || String(
    oldPrefs?.playerAge || localStorage.getItem('mafiaManGuestAge') || ''
  );
  const gender = genderInput?.value || oldPrefs?.playerGender ||
    localStorage.getItem('mafiaManGuestGender') || '';
  const age = ageText ? Number(ageText) : null;
  const validAge = Number.isInteger(age) && age >= 1 && age <= 120;
  const validGender = ['male', 'female', 'other'].includes(gender);

  if (!name || name.length < 2) throw new Error('نام بازیکن باید حداقل ۲ حرف باشد.');
  if (requireDemographics && !validAge) throw new Error('سن معتبر را وارد کن.');
  if (requireDemographics && !validGender) throw new Error('لطفاً جنسیت را انتخاب کن.');
  if (ageText && !validAge) throw new Error('سن ذخیره‌شده معتبر نیست.');
  if (gender && !validGender) throw new Error('جنسیت ذخیره‌شده معتبر نیست.');

  userName = name;
  savedAvatarRef = savedAvatarRef || localStorage.getItem('mafiaManGuestAvatar') || 'preset:masked';
  localStorage.setItem('mafiaManGuestAvatar', savedAvatarRef);
  localStorage.setItem('mafiaManGuestName', name);
  if (validAge) localStorage.setItem('mafiaManGuestAge', String(age));
  if (validGender) localStorage.setItem('mafiaManGuestGender', gender);

  if (nameInput) nameInput.value = name;
  if (validAge && ageInput) ageInput.value = String(age);
  if (validGender && genderInput) genderInput.value = gender;

  const nextPrefs = { ...oldPrefs, playerName: name, playerAvatarRef: savedAvatarRef };
  if (validAge) nextPrefs.playerAge = age;
  if (validGender) nextPrefs.playerGender = gender;
  try {
    await account.updatePrefs({ prefs: nextPrefs });
  } catch (error) {
    console.warn('Saving profile preferences failed:', error);
  }
  return { name, age: validAge ? age : null, gender: validGender ? gender : '', avatarRef: savedAvatarRef };
}


 
function getName(){return $('welcomeName').value.trim()||userName||'بازیکن'}
function showAuth(mode){
 const login=mode==='email';
 $('emailMode').classList.toggle('hidden',!login);
 $('registerMode').classList.toggle('hidden',login);
 authSay('');
}

function phaseLabel(p){
 return({lobby:'لابی',night:'شب',discussion:'گفتگو',voting:'رأی‌گیری اولیه',
 defense:'دفاعیه یک‌دقیقه‌ای',finalVoting:'رأی خروج نهایی',
 finished:'پایان بازی',closed:'اتاق بسته شده'})[p]||p;
}
function roleLabel(r){return ROLE_NAMES[r]||r||'نامشخص'}

const SCENARIO_INFO = {
  classic: {
    label: 'کلاسیک',
    english: 'CLASSIC',
    image: 'https://www.you-event.ru/wp-content/uploads/2023/07/group-gangsters-playing-poker-around-dark-room-with-lights-smoke-generative-ai.jpg.webp',
    alt: 'جلسه مافیایی کلاسیک؛ گنگسترها دور میز پوکر در اتاقی تاریک',
    icon: '♛'
  },
  commando: {
    label: 'تکاور',
    english: 'COMMANDO',
    image: 'https://nezzal.com/assets/mafia-cover-C-iLFZqd.png',
    alt: 'سایه نیروهای عملیاتی در شهر سرخ و تاریک',
    icon: '✦'
  },
  negotiation: {
    label: 'مذاکره',
    english: 'NEGOTIATION',
    image: 'https://files.idyllic.app/files/static/1995270?optimizer=image&width=640',
    alt: 'جلسه محرمانه مذاکره سران مافیا دور میز',
    icon: '♜'
  },
  shadow_family: {
    label: 'خاندان سایه‌ها',
    english: 'SHADOW FAMILY',
    image: 'https://www.iamfy.co/cdn/shop/files/m_2Fx1000_2F2fdee3bc-9117-499b-9793-8e8452af8ed5_274f7099-9d88-4f2d-94fd-e42bbe29aa0f.jpg?v=1760600570&width=1200',
    alt: 'رئیس خاندان و اعضای خانواده مافیا در نشست شبانه',
    icon: '♛'
  },
  blood_contract: {
    label: 'پیمان خون',
    english: 'BLOOD CONTRACT',
    image: 'https://files.idyllic.app/files/static/3184891?optimizer=image&width=384',
    alt: 'دست‌های مافیا بر سر میز قرمز؛ پیمان محرمانه',
    icon: '⚔'
  },
  blackout: {
    label: 'خاموشی شهر',
    english: 'CITY BLACKOUT',
    image: 'https://nezzal.com/assets/mafia-cover-C-iLFZqd.png',
    alt: 'شهر نئونی خاموش و سایه‌های مرموز مافیا',
    icon: '🌑'
  },
  double_agent: {
    label: 'جاسوس دوچهره',
    english: 'DOUBLE AGENT',
    image: 'https://assets.promptbase.com/DALLE_IMAGES/7qh6FSKHp9XZHPYdFRZNEcFSZCG2/resized/1703093380776n_1000x1000.webp?alt=media&token=2ade9447-6ba1-466c-b15e-51faeb749ee3',
    alt: 'مردان ناشناس در لباس‌های تیره؛ فضای جاسوسی و خیانت',
    icon: '🕵'
  },
  jack: {
    label: 'جک',
    english: 'JACK',
    image: 'https://images4.alphacoders.com/141/thumb-1920-1410263.png',
    alt: 'بازی مرموز کارت و پوکر در جمع گنگسترها',
    icon: '♠'
  },
  nostradamus: {
    label: 'نوستراداموس',
    english: 'NOSTRADAMUS',
    image: 'https://files.idyllic.app/files/static/3121000?optimizer=image&width=640',
    alt: 'سران مافیا در حال بررسی کارت‌ها و پیش‌بینی حرکت بعدی',
    icon: '🔮'
  }
};

function applyScenarioRoomBackground(scenarioKey){
  const roomPanel=document.querySelector('#game .royal-room');
  if(!roomPanel)return;
  const scenario=SCENARIO_INFO[scenarioKey]||SCENARIO_INFO.classic;
  const safeImage=String(scenario.image||'').replace(/["\\\\]/g,'');
  roomPanel.style.backgroundImage=
    'linear-gradient(180deg,rgba(5,5,5,.70),rgba(5,5,5,.82)),url("'+safeImage+'")';
  roomPanel.style.backgroundSize='cover';
  roomPanel.style.backgroundPosition='center';
  roomPanel.style.backgroundRepeat='no-repeat';
  roomPanel.dataset.scenario=String(scenarioKey||'classic');
}

function scenarioHint(){
  const value = $('scenario').value;
  const info = SCENARIO_INFO[value] || SCENARIO_INFO.classic;
$('scenarioInfo').textContent =
  value === 'negotiation'
    ? 'سناریوی مذاکره: پدرخوانده، مافیا، مذاکره‌کننده، دکتر، کارآگاه، تک‌تیرانداز، خبرنگار، زره‌پوش و شهروند.'
    : value === 'commando'
    ? 'سناریوی تکاور: پدرخوانده، ناتو، گروگان‌گیر، تکاور، کارآگاه، دکتر، نگهبان، تفنگدار و شهروند.'
    : value === 'shadow_family'
    ? 'خاندان سایه‌ها: پدرخوانده، مافیا، مذاکره‌کننده، گروگان‌گیر، دکتر، کارآگاه، خبرنگار، نگهبان و زره‌پوش.'
    : value === 'blood_contract'
    ? 'پیمان خون: پدرخوانده، مافیا، گروگان‌گیر، تک‌تیرانداز، دکتر، نگهبان، کارآگاه، تفنگدار و زره‌پوش.'
    : value === 'blackout'
    ? 'خاموشی شهر: پدرخوانده، مافیا، ناتو، تکاور، تفنگدار، دکتر، کارآگاه، خبرنگار و نگهبان.'
    : value === 'double_agent'
    ? 'جاسوس دوچهره: پدرخوانده، مافیا، مذاکره‌کننده، ناتو، خبرنگار، کارآگاه، تک‌تیرانداز، زره‌پوش و نگهبان.'
    : value === 'jack'
    ? 'جک: پدرخوانده، مافیا، جکِ مستقل، دکتر، کارآگاه، نگهبان، تک‌تیرانداز، خبرنگار و شهروند؛ جک برای پیروزی مستقل رقابت می‌کند.'
    : value === 'nostradamus'
    ? 'نوستراداموس: پدرخوانده، مافیا، نوستراداموسِ پیشگو، دکتر، کارآگاه، خبرنگار، زره‌پوش، نگهبان و شهروند؛ پیشگو در جبهه شهروندان است.'
    : 'سناریوی کلاسیک؛ نقش‌ها متناسب با تعداد بازیکنان انتخاب می‌شوند.';

  const image = $('scenarioPreviewImage');
  const label = $('scenarioPreviewLabel');

  if(image){
    image.src = info.image;
    image.alt = info.alt;
  }

  if(label){
    label.textContent = info.icon + ' سناریوی ' + info.label;
  }
}


function openGameEntry(){
  $('mainMenu').classList.add('hidden');
  $('game').classList.add('hidden');
  $('entry').classList.remove('hidden');
  $('lobbyChooser').classList.remove('hidden');
  $('lobbyWorkspace').classList.add('hidden');
  document.body.classList.add('mafia-entry-open');
  window.scrollTo({top:0,behavior:'instant'});
}

function updateRoomPrivacyFields(){const p=$('roomPrivacy')?.value||'public';$('roomPasswordWrap')?.classList.toggle('hidden',p!=='private')}
function collectRoomSettings(){
 const privacy=$('roomPrivacy')?.value||'public',password=$('roomPassword')?.value||'';
 if(privacy==='private'&&password.length<4)throw new Error('برای لابی خصوصی، رمز حداقل ۴ کاراکتری وارد کن.');
 const duration=id=>Number($(id)?.value||60);
 return {title:($('roomTitle')?.value||'').trim().slice(0,40),description:($('roomDescription')?.value||'').trim().slice(0,180),privacy,password,allowSpectators:!!$('allowSpectators')?.checked,assistantModeratorName:($('assistantModeratorName')?.value||'').trim().slice(0,40),autoStart:!!$('autoStartRoom')?.checked,minimumPlayerLevel:Number($('minimumPlayerLevel')?.value||1),language:$('roomLanguage')?.value||'fa',timings:{night:duration('nightDuration'),day:duration('dayDuration'),vote:duration('voteDuration'),defense:60},enableMusic:!!$('enableMusic')?.checked};
}

async function prepareRoomSettingsForStorage(settings){
 const safe={...settings};
 if(safe.privacy!=='private'){delete safe.password;return safe;}
 const password=String(safe.password||'');
 if(password.length<4)throw new Error('رمز اتاق خصوصی باید حداقل ۴ کاراکتر باشد.');
 if(!window.crypto?.subtle)throw new Error('مرورگر شما از رمزنگاری امن پشتیبانی نمی‌کند؛ ساخت اتاق خصوصی ممکن نیست.');
 const salt=window.crypto.getRandomValues(new Uint8Array(16));
 const key=await window.crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveBits']);
 const bits=await window.crypto.subtle.deriveBits({name:'PBKDF2',salt,iterations:150000,hash:'SHA-256'},key,256);
 const hex=bytes=>Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('');
 safe.passwordSalt=hex(salt);
 safe.passwordHash=hex(new Uint8Array(bits));
 delete safe.password;
 return safe;
}
function toggleRoomCreationSettings(open){
  const panel=$('roomCreationSettings');
  const button=$('openRoomBuilder');
  if(!panel||!button)return;
  const show=!!open;
  panel.classList.toggle('hidden',!show);
  button.classList.toggle('hidden',show);
  button.setAttribute('aria-expanded',String(show));
  if(show){
    panel.scrollIntoView({behavior:'smooth',block:'start'});
    setTimeout(()=> $('maxPlayers')?.focus({preventScroll:true}),180);
  }
}

async function selectLobbyMode(mode){
  window.scrollTo({top:0,behavior:'instant'});
  window.mafiaLobbyMode=mode;
  $('lobbyChooser').classList.add('hidden');
  $('lobbyWorkspace').classList.remove('hidden');
  const training=mode==='training';
  const builderButton=$('openRoomBuilder');
  if(builderButton)builderButton.disabled=false;
  $('trainingLobbyPanel').classList.toggle('hidden',!training);
  $('professionalLobbyPanel').classList.toggle('hidden',mode!=='professional');
  document.querySelectorAll('#lobbyWorkspace > .luxury-panel').forEach(panel=>{
    if(!['trainingLobbyPanel','professionalLobbyPanel'].includes(panel.id)) panel.classList.toggle('hidden',training);
  });
  if(mode==='professional'){
    $('lobbyModeLabel').textContent='لابی حرفه‌ای';
    $('lobbyModeSubtitle').textContent='ELITE ARENA • لیگ رقابت';
    await refreshProfessionalLobby();
  }else if(training){
    $('lobbyModeLabel').textContent='لابی آموزشی';
    $('lobbyModeSubtitle').textContent='MAFIA ACADEMY • مسیر یادگیری';
  }else{
    $('lobbyModeLabel').textContent='لابی دوستانه';
    $('lobbyModeSubtitle').textContent='PRIVATE CLUB • بازی دوستانه';
  }
  if(!training) loadPublicRooms();
}

let professionalProgressCache=null;
async function refreshProfessionalLobby(){
  const note=$('proAccessNote');
  if(note){note.className='pro-access-note';note.textContent='در حال دریافت سطح و امتیاز از سرور...'}
  try{
    const result=await callSocial('getProgressHub');
    if(!result?.success)throw new Error(result?.message||'اطلاعات پیشرفت در دسترس نیست.');
    professionalProgressCache=result.myProfile||null;
    const p=professionalProgressCache||{};
    const level=Math.max(1,Number(p.level)||1),xp=Math.max(0,Number(p.xp)||0);
    $('proPlayerLevel').textContent=level.toLocaleString('fa-IR');
    $('proPlayerXp').textContent=xp.toLocaleString('fa-IR');
    $('proPlayerRank').textContent=p.rank?('#'+Number(p.rank)).toLocaleString('fa-IR'):'—';
    const unlocked=level>=3;
    let official={authorized:false};
    try{official=await callSocial('checkOfficialModerator')||{authorized:false};}catch(roleError){console.warn('Official moderator check:',roleError);}
    window.mafiaOfficialModerator=official.authorized===true;
    const canCreate=unlocked&&window.mafiaOfficialModerator;
    if(note){
      note.classList.toggle('is-locked',!canCreate);
      note.classList.toggle('is-open',canCreate);
      note.textContent=!unlocked
        ? '🔒 برای ورود به لیگ حرفه‌ای به سطح ۳ نیاز داری.'
        : canCreate
          ? '♛ دسترسی گرداننده رسمی تأیید شد؛ امکان ساخت اتاق حرفه‌ای فعال است.'
          : '🔒 ساخت اتاق در لابی حرفه‌ای فقط برای گردانندگان رسمی و مدیر اصلی مجاز است.';
    }
    const builder=$('openRoomBuilder');
    if(builder){builder.disabled=!canCreate;builder.title=canCreate?'ساخت اتاق حرفه‌ای':'فقط گردانندگان رسمی اجازه ساخت اتاق حرفه‌ای دارند.'}
    const createPanel=$('roomCreationSettings');
    if(createPanel&&!canCreate)createPanel.classList.add('hidden');
    if(builder)builder.classList.toggle('hidden',!canCreate);
  }catch(error){
    if(note){note.className='pro-access-note is-locked';note.textContent='امکان بررسی رتبه از سرور وجود ندارد؛ برای جلوگیری از نمایش رتبه نادرست، ورود حرفه‌ای موقتاً غیرفعال است.'}
    const builder=$('openRoomBuilder');if(builder)builder.disabled=true;
    console.warn('Professional lobby progress:',error);
  }
}

function toggleTrainingLesson(lesson){
  const lessons={
    basics:{title:'شروع بازی و قوانین',body:'بازی با تقسیم مخفی نقش‌ها آغاز می‌شود. در شب، نقش‌های دارای توانایی اقدام می‌کنند؛ در روز، همه بازیکنان گفت‌وگو و تحلیل می‌کنند. هدف شهروندان شناسایی مافیاست و هدف مافیا حذف مهره‌های شهروندی و رسیدن به برتری عددی است.'},
    roles:{title:'آشنایی با نقش‌ها',body:'گادفادر رهبر گروه مافیاست. مافیا شبانه هماهنگ عمل می‌کند. دکتر می‌تواند از یک بازیکن محافظت کند و کارآگاه با بررسی هدف، سرنخ می‌گیرد. نقش‌های مستقل هدف و شرط پیروزی مخصوص خودشان را دارند؛ جزئیات هر سناریو ممکن است متفاوت باشد.'},
    speech:{title:'صحبت و دفاع حرفه‌ای',body:'به‌جای اتهام بدون دلیل، رفتارها و تناقض‌ها را با مثال توضیح بده. زمان صحبت را مدیریت کن، به سؤال‌ها مستقیم جواب بده و هنگام دفاع، مسیر تصمیم‌ها و رأی‌هایت را روشن کن. به یک نشانه اکتفا نکن؛ چند سرنخ را کنار هم بگذار.'},
    voting:{title:'رأی‌گیری و خروج',body:'در رأی‌گیری اولیه، بازیکنان به هدف موردنظر رأی می‌دهند. فردی که بیشترین رأی را بگیرد فرصت دفاع یک‌دقیقه‌ای دارد. سپس رأی نهایی خروج برگزار می‌شود و نتیجه بر اساس حدنصاب تعیین‌شده در قوانین همان بازی محاسبه می‌شود.'}
  };
  const item=lessons[lesson];
  if(!item)return;
  $('trainingLessonContent').innerHTML='<strong>'+item.title+'</strong><p>'+item.body+'</p>';
}

function backToLobbyChooser(){
  $('lobbyWorkspace').classList.add('hidden');
  $('lobbyChooser').classList.remove('hidden');
}

function backToMainMenu(){
 $('game').classList.add('hidden');
 $('entry').classList.add('hidden');
 $('mainMenu').classList.remove('hidden');
 document.body.classList.remove('mafia-entry-open');
 window.scrollTo({top:0,behavior:'instant'});
}

function showMenuSection(title,message){
 const panel=$('menuInfo'),titleNode=$('menuInfoTitle'),textNode=$('menuInfoText');
 if(titleNode)titleNode.textContent=title;
 if(textNode)textNode.textContent=message;
 const settings=$('settingsContent'),profile=$('profileContent');
 if(settings){settings.hidden=true;settings.style.setProperty('display','none','important');}
 if(profile){profile.hidden=true;profile.style.setProperty('display','none','important');}
 if(panel){panel.hidden=false;panel.classList.remove('hidden');panel.style.setProperty('display','block','important');panel.scrollTop=0;}
 document.body.classList.add('menu-subpage-open');
}
function openGameSettings(){
 const panel=$('menuInfo'),title=$('menuInfoTitle'),description=$('menuInfoText');
 const settings=$('settingsContent'),profile=$('profileContent');
 if(!panel||!settings){console.error('Game settings panel is missing');return;}
 if(title)title.textContent='تنظیمات بازی';
 if(description)description.textContent='تنظیمات تجربه بازی خود را مدیریت کن.';
 if(profile){profile.hidden=true;profile.setAttribute('hidden','');profile.style.setProperty('display','none','important');}
 settings.hidden=false;settings.removeAttribute('hidden');settings.classList.remove('hidden');
 settings.style.setProperty('display','block','important');
 panel.hidden=false;panel.removeAttribute('hidden');panel.classList.remove('hidden');
 panel.style.setProperty('display','block','important');
 document.body.classList.add('menu-subpage-open');
 panel.scrollTop=0;
}
function closeMenuSection(){
 const panel=$('menuInfo'),settings=$('settingsContent'),profile=$('profileContent');
 if(settings){settings.hidden=true;settings.setAttribute('hidden','');settings.style.setProperty('display','none','important');}
 if(profile){profile.hidden=true;profile.setAttribute('hidden','');profile.style.setProperty('display','none','important');}
 if(panel){panel.hidden=true;panel.classList.add('hidden');panel.style.removeProperty('display');}
 document.body.classList.remove('menu-subpage-open');
}


function profileNumber(value) {
  return Number(value || 0).toLocaleString('fa-IR');
}

function fillProfileStats(profile, balance) {
  const values = {
    profileLevel: profile?.level ?? 1,
    profileXp: profile?.xp ?? 0,
    profileGames: profile?.gamesPlayed ?? 0,
    profileWins: profile?.wins ?? 0,
    profileLosses: profile?.losses ?? 0,
    profileCoins: balance ?? 0
  };

  Object.entries(values).forEach(([id, value]) => {
    const node = $(id);
    if (node) node.textContent = profileNumber(value);
  });
}

async function openPlayerProfile() {
  const message = $('profileMessage');

  try {
    requireSdk();

    const accountUser = await account.get();
    userId = accountUser.$id;

    message.textContent = 'در حال دریافت پروفایل...';

    const profileResult = await callSocial('getMyProfile');

    if (!profileResult || profileResult.success !== true) {
      throw new Error(
        profileResult?.message || 'دریافت پروفایل ناموفق بود.'
      );
    }

    const profile = profileResult.profile || null;
    const prefs = await account.getPrefs();

    $('settingsContent').hidden = true;
    $('settingsContent').style.setProperty('display','none','important');
    $('profileContent').hidden = false;
    $('profileContent').style.removeProperty('display');
    $('menuInfoTitle').textContent = 'پروفایل من';

    $('profileUsername').value =
      profile?.username || prefs?.playerUsername || '';

    $('profileFirstName').value =
      profile?.firstName || prefs?.playerFirstName ||
      accountUser.name || '';

    $('profileLastName').value =
      profile?.lastName || prefs?.playerLastName || '';

    $('profileAge').value =
      profile?.age ?? prefs?.playerAge ?? '';

    $('profileGender').value =
      profile?.gender || prefs?.playerGender || '';

    $('profileBio').value = profile?.bio || '';

    await loadSavedAvatar(profile?.avatarFileId || '');

    renderPlayerAvatar(
      $('profileAvatarPreview'),
      savedAvatarRef,
      '♟'
    );

    let balance = 0;

    try {
      const storeResult = await callSocial('getStoreData');
      balance = Number(storeResult?.wallet?.balance || 0);
    } catch (storeError) {
      console.warn('Wallet loading failed:', storeError);
    }

    fillProfileStats(profile, balance);

    message.textContent = profile
      ? 'پروفایل ذخیره‌شده شما بارگذاری شد.'
      : 'پروفایل هنوز ساخته نشده است؛ اطلاعات را تکمیل کن.';

    $('menuInfo').classList.remove('hidden');
    document.body.classList.add('menu-subpage-open');

    } catch (error) {
    console.error('Profile error:', error);

    $('menuInfo').classList.remove('hidden');

    message.textContent =
      'دریافت پروفایل ناموفق بود: ' + error.message;
  }
}

async function saveProfileChanges() {
    
  const message = $('profileMessage');

  try {
    requireSdk();

    const username =
      $('profileUsername').value.trim().toLowerCase();

    const firstName =
      $('profileFirstName').value.trim();

    const lastName =
      $('profileLastName').value.trim();

    const ageText =
      $('profileAge').value.trim();

    const age = Number(ageText);
    const gender = $('profileGender').value;
    const bio = $('profileBio').value.trim();

    if (!/^[a-z0-9_]{3,20}$/.test(username)) {
      throw new Error(
        'نام کاربری باید ۳ تا ۲۰ کاراکتر و شامل حروف انگلیسی کوچک، عدد یا _ باشد.'
      );
    }

    if (firstName.length < 2) {
      throw new Error('نام باید حداقل ۲ حرف باشد.');
    }

    if (lastName.length < 2) {
      throw new Error('نام خانوادگی باید حداقل ۲ حرف باشد.');
    }

    if (
      !ageText ||
      !Number.isInteger(age) ||
      age < 13 ||
      age > 100
    ) {
      throw new Error('سن معتبر بین ۱۳ تا ۱۰۰ وارد کن.');
    }

    if (![
      'male',
      'female',
      'prefer_not_to_say'
    ].includes(gender)) {
      throw new Error('جنسیت را انتخاب کن.');
    }

    message.textContent = 'در حال ذخیره پروفایل...';

    const result = await callSocial('saveMyProfile', {
      username,
      firstName,
      lastName,
      age,
      gender,
      bio,
      avatarFileId: savedAvatarRef || ''
    });

    if (!result || result.success !== true) {
      throw new Error(
        result?.message || 'ذخیره پروفایل ناموفق بود.'
      );
    }

    const oldPrefs = await account.getPrefs();

    await account.updatePrefs({
      prefs: {
        ...oldPrefs,
        playerName: firstName,
        playerFirstName: firstName,
        playerLastName: lastName,
        playerUsername: username,
        playerAge: age,
        playerGender: gender
      }
    });

    userName = firstName + ' ' + lastName;

    if (myPlayerRow) {
      await db.updateRow({
        databaseId: CFG.database,
        tableId: CFG.players,
        rowId: myPlayerRow,
        data: {
          PlayerName: userName
        }
      });
    }

    if ($('userLabel')) {
      $('userLabel').textContent = 'بازیکن: ' + userName;
    }

    if ($('menuPlayerName')) {
      $('menuPlayerName').textContent = userName;
    }

    if ($('welcomeName')) {
      $('welcomeName').value = userName;
    }

    message.textContent =
      result.message || 'پروفایل با موفقیت ذخیره شد.';

    say('پروفایل شما ذخیره شد.');

  } catch (error) {
    console.error('Profile save error:', error);
    message.textContent =
      error.message || 'ذخیره پروفایل ناموفق بود.';
  }
}

/* ورود و حساب */

// حذف نویسه‌های نامرئی و کنترل جهت متن که ممکن است از کیبورد فارسی وارد ایمیل شوند
function cleanAuthEmail(value) {
  return String(value || '')
    .normalize('NFKC')
    .replace(/[\u200B-\u200F\u061C\u202A-\u202E\u2060-\u206F\uFEFF]/g, '')
    .replace(/\s+/g, '')
    .trim()
    .toLowerCase();
}

async function emailRegister() {
  const button=$('registerAccountButton');
  if(button?.disabled)return;
  const oldLabel=button?.textContent||'ساخت حساب جدید';
  let attemptedEmail='';
  try {
    if(button){button.disabled=true;button.textContent='در حال ساخت حساب...'}
    requireSdk();
    const email=cleanAuthEmail($('email').value);
    attemptedEmail=email;
    const password=$('password').value;
    const name=$('welcomeName').value.trim();
    const ageText=$('playerAge').value.trim();
    const gender=$('playerGender').value;
    if(!name||name.length<2)throw new Error('نام بازیکن باید حداقل ۲ حرف باشد.');
    const age=Number(ageText);
    if(!ageText||!Number.isInteger(age)||age<1||age>120)throw new Error('سن معتبر بین ۱ تا ۱۲۰ سال وارد کن.');
    if(!['male','female','other'].includes(gender))throw new Error('لطفاً جنسیت را انتخاب کن.');
    if(!email||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new Error('یک ایمیل معتبر وارد کن.');
    if(!password||password.length<8)throw new Error('رمز عبور باید حداقل ۸ کاراکتر باشد.');
    authSay('در حال ساخت حساب امن...');
    // ثبت‌نام مستقیم با REST؛ برای حذف هرگونه ابهام در تبدیل پارامترهای SDK
    const signupResponse=await fetch(CFG.endpoint+'/account',{
      method:'POST',
      headers:{
        'Content-Type':'application/json',
        'X-Appwrite-Project':CFG.project
      },
      body:JSON.stringify({
        userId:Appwrite.ID.unique(),
        email:email,
        password:password,
        name:name
      })
    });
    let signupResult={};
    try{signupResult=await signupResponse.json()}catch(_){}
    if(!signupResponse.ok){
      const signupError=new Error(signupResult.message||('خطای ثبت‌نام (HTTP '+signupResponse.status+')'));
      signupError.type=signupResult.type||'signup_request_failed';
      signupError.code=signupResponse.status;
      throw signupError;
    }
    authSay('حساب ساخته شد؛ در حال ورود...');
    await account.createEmailPasswordSession({email:email, password:password});
    await saveRequiredProfile();
    await enterApp();
    authSay('');
  } catch(error) {
    console.error('Register error details:', {
      message:error?.message, type:error?.type, code:error?.code,
      email:attemptedEmail, emailJSON:JSON.stringify(attemptedEmail),
      emailCodePoints:Array.from(attemptedEmail).map(ch=>ch.codePointAt(0))
    });
    const detail=error?.message||'ساخت حساب ناموفق بود. دوباره تلاش کن.';
    const code=error?.type||error?.code||'بدون کد';
    authSay(detail+' [کد: '+code+'] ایمیل ارسالی: '+JSON.stringify(attemptedEmail));
  } finally {
    if(button){button.disabled=false;button.textContent=oldLabel}
  }
}

async function emailLogin() {
  const button=$('loginAccountButton');
  if(button?.disabled)return;
  const oldLabel=button?.textContent||'ورود به حساب';
  try {
    if(button){button.disabled=true;button.textContent='در حال ورود...'}
    requireSdk();
    const email=cleanAuthEmail($('loginEmail').value);
    const password=$('loginPassword').value;
    if(!email||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new Error('ایمیل معتبر را وارد کن.');
    if(!password)throw new Error('رمز عبور را وارد کن.');
    authSay('در حال بررسی حساب...');
    await account.createEmailPasswordSession({email:email, password:password});
    const u=await account.get();
    userId=u.$id;
    let prefs={};
    try{
      const result=await account.getPrefs();
      prefs=result?.prefs&&typeof result.prefs==='object'?result.prefs:(result||{});
    }catch(error){console.warn('Profile preferences unavailable:',error)}
    if(!$('welcomeName').value.trim())$('welcomeName').value=prefs.playerName||u.name||'';
    if(!$('playerAge').value.trim()&&prefs.playerAge)$('playerAge').value=String(prefs.playerAge);
    if(!$('playerGender').value&&prefs.playerGender)$('playerGender').value=prefs.playerGender;
    if(!localStorage.getItem('mafiaManGuestAvatar')&&prefs.playerAvatarRef){
      savedAvatarRef=prefs.playerAvatarRef;
      localStorage.setItem('mafiaManGuestAvatar',savedAvatarRef);
    }
    await saveRequiredProfile({requireDemographics:false});
    await enterApp();
    authSay('');
  } catch(error) {
    console.error('Login error:',error);
    authSay(error?.message||'ورود با ایمیل ناموفق بود. ایمیل و رمز عبور را بررسی کن.');
  } finally {
    if(button){button.disabled=false;button.textContent=oldLabel}
  }
}


async function ensureAuth(){
 try{requireSdk();const u=await account.get();userId=u.$id;userName=u.name||userName||'بازیکن';return u}
 catch(e){return null}
}

async function enterApp(){
 requireSdk();
 const u=await account.get();
 userId=u.$id;
 let prefs={};
 try{
   const result=await account.getPrefs();
   prefs=result?.prefs&&typeof result.prefs==='object'?result.prefs:(result||{});
 }catch(error){console.warn('Profile preferences unavailable:',error)}
 userName=$('welcomeName')?.value.trim()||prefs.playerName||u.name||'بازیکن';
 $('welcomeName').value=userName;
 showMainGameScreen();
 if ($('userLabel')) $('userLabel').textContent='بازیکن: '+userName;
 if ($('menuPlayerName')) $('menuPlayerName').textContent=userName;
 $('mainMenu').classList.remove('hidden');
 $('entry').classList.add('hidden');
 $('game').classList.add('hidden');
 try{await loadSavedAvatar()}catch(error){console.warn('Avatar loading skipped:',error)}
 try{await loadPublicRooms()}catch(error){console.warn('Public rooms loading skipped:',error);say('ورود موفق بود؛ دریافت اتاق‌های عمومی موقتاً ناموفق شد.')}
}

/* توابع سرور */
async function callFunction(functionId,data){
 requireSdk();
 const ex=await functions.createExecution({
  functionId,body:JSON.stringify(data),async:false,path:'/',method:'POST'
 });
 let out=ex.responseBody||'{}';
 if(typeof out==='string'){
  try{out=JSON.parse(out)}catch(e){throw new Error('پاسخ تابع قابل خواندن نیست: '+out)}
 }
 if(ex.statusCode&&ex.statusCode>=400)throw new Error(out.message||'خطای تابع: '+ex.statusCode);
 if(out&&out.success===false)throw new Error(out.message||'عملیات ناموفق بود.');
 return out;
}
async function callRole(action,data={}){
 return callFunction(CFG.roleFunction,{...data,action,roomcode:currentRoom});
}
async function callSocial(action,data={}){
 // برای عملیات مربوط به اتاق‌های دیگر (مثل تماشای زنده)،
 // کد صریح ارسالی باید بر کد اتاق فعلی اولویت داشته باشد.
 const roomcode = data.roomcode || currentRoom;
 return callFunction(CFG.socialFunction,{...data,action,roomcode});
}

/* ==========================
   MAFIA MAN STORE - FRONTEND
========================== */

let storeDataCache = null;

function storeMessage(message) {
  const el = $('storeMessage');
  if (el) el.textContent = message || '';
}

function storeNumber(value) {
  return Number(value || 0).toLocaleString('fa-IR');
}

function ensureStorePanel() {
  let panel = $('storePanel');
  if (panel) return panel;

  panel = document.createElement('section');
  panel.id = 'storePanel';
  panel.className = 'panel hidden';

  panel.innerHTML = `
    <h2>🛒 فروشگاه MAFIA MAN</h2>
    <button onclick="closeStore()">بازگشت</button>

    <div class="player-card">
      <strong>موجودی کیف پول</strong>
      <div id="storeBalance">🪙 ۰</div>
    </div>

    <div id="storeMessage"></div>

    <h3>🎁 کالاهای فروشگاه</h3>
    <div id="storeItems"></div>

    <h3>🎒 وسایل من</h3>
    <div id="storeInventory"></div>

    <h3>📜 تاریخچه تراکنش‌ها</h3>
    <div id="storeTransactions"></div>
  `;

  ($('app') || document.body).appendChild(panel);
  return panel;
}

async function openStore() {
  ensureStorePanel();

  if (!userId) {
    say('ابتدا وارد حساب کاربری شو.');
    return;
  }

  $('mainMenu')?.classList.add('hidden');
  document.body.classList.add('menu-subpage-open');
  $('storePanel')?.classList.remove('hidden');

  storeMessage('در حال اتصال به فروشگاه...');
  await loadStoreData();
  await loadStoreTransactions();
}

function closeStore() {
  $('storePanel')?.classList.add('hidden');
  $('mainMenu')?.classList.remove('hidden');
  document.body.classList.remove('menu-subpage-open');
  storeMessage('');
}


async function loadStoreData() {
  try {
    if (!userId) throw new Error('ابتدا وارد حساب شو.');

    const result = await callSocial('getStoreData');

    if (!result || result.success !== true) {
      throw new Error(
        result?.message || 'دریافت اطلاعات فروشگاه ناموفق بود.'
      );
    }

    storeDataCache = result;

    const balance = Number(result.wallet?.balance || 0);
    const balanceEl = $('storeBalance');

    if (balanceEl) {
      balanceEl.textContent = '🪙 ' + storeNumber(balance);
    }

    renderStoreItems(result.items || [], result.inventory || []);
    renderStoreInventory(result.items || [], result.inventory || []);

    storeMessage('فروشگاه با موفقیت بروزرسانی شد.');

  } catch (error) {
    console.error('Store data error:', error);
    storeMessage('خطا در فروشگاه: ' + error.message);
  }
}


function renderStoreItems(items, inventory) {
  const root = $('storeItems');
  if (!root) return;

  root.replaceChildren();

  const activeItems = items.filter(item =>
    item.isActive !== false
  );

  if (!activeItems.length) {
    root.textContent = 'در حال حاضر کالایی برای فروش وجود ندارد.';
    return;
  }

  for (const item of activeItems) {
    const card = document.createElement('div');
    card.className = 'player-card';
    card.style.margin = '12px 0';
    card.style.padding = '12px';

    if (item.imageUrl) {
      try {
        const imageUrl = new URL(item.imageUrl);
        if (imageUrl.protocol === 'https:' || imageUrl.protocol === 'http:') {
          const img = document.createElement('img');
          img.src = imageUrl.href;
          img.alt = item.name || 'کالای فروشگاه';
          img.loading = 'lazy';
          img.style.width = '100%';
          img.style.maxHeight = '180px';
          img.style.objectFit = 'contain';
          img.style.borderRadius = '10px';
          card.appendChild(img);
        }
      } catch (_) {}
    }

    const title = document.createElement('h3');
    title.textContent = item.name || 'کالای بدون نام';

    const description = document.createElement('p');
    description.className = 'small';
    description.textContent = item.description || '';

    const price = document.createElement('p');
    price.style.color = '#e8c36c';
    price.textContent = 'قیمت: ' + storeNumber(item.price) + ' سکه';

    const stock = document.createElement('p');
    stock.className = 'small';
    stock.textContent =
      Number(item.stock) < 0
        ? 'موجودی: نامحدود'
        : 'موجودی: ' + storeNumber(item.stock);

    const owned = inventory.find(row => row.itemId === item.$id);
    const ownedText = document.createElement('p');
    ownedText.className = 'small';
    ownedText.textContent = owned
      ? 'تعداد در وسایل شما: ' + storeNumber(owned.quantity)
      : 'این کالا هنوز خریداری نشده است.';

    const buyButton = document.createElement('button');
    buyButton.className = 'wide gold-action';
    buyButton.textContent = '🛒 خرید کالا';
    buyButton.disabled =
      Number(item.stock) === 0 ||
      Number(item.price) < 0;

    buyButton.addEventListener('click', () => {
      buyStoreItemUI(item.$id, item.name);
    });

    card.append(
      title,
      description,
      price,
      stock,
      ownedText,
      buyButton
    );

    root.appendChild(card);
  }
}

function renderStoreInventory(items, inventory) {
  const root = $('storeInventory');
  if (!root) return;

  root.replaceChildren();

  if (!inventory.length) {
    root.textContent = 'هنوز کالایی خریداری نکرده‌ای.';
    return;
  }

  for (const row of inventory) {
    const item = items.find(x => x.$id === row.itemId);

    const card = document.createElement('div');
    card.className = 'player-card';
    card.style.margin = '10px 0';
    card.style.padding = '10px';

    const title = document.createElement('strong');
    title.textContent = item?.name || 'کالای ذخیره‌شده';

    const quantity = document.createElement('p');
    quantity.className = 'small';
    quantity.textContent = 'تعداد: ' + storeNumber(row.quantity);

    const equipped = document.createElement('p');
    equipped.className = 'small';
    equipped.textContent = row.isEquipped
      ? 'وضعیت: فعال'
      : 'وضعیت: غیرفعال';

    const equipButton = document.createElement('button');
    equipButton.className = 'wide';
    equipButton.textContent = row.isEquipped
      ? '✓ فعال است'
      : 'فعال‌سازی کالا';
    equipButton.disabled = !!row.isEquipped;
    equipButton.addEventListener('click', () => {
      equipStoreItemUI(row.itemId);
    });

    const giftButton = document.createElement('button');
    giftButton.className = 'wide secondary';
    giftButton.textContent = '🎁 هدیه به بازیکن';
    giftButton.addEventListener('click', () => {
      giftStoreItemUI(row.itemId, item?.name || 'کالا');
    });

    card.append(title, quantity, equipped, equipButton, giftButton);
    root.appendChild(card);
  }
}

async function buyStoreItemUI(itemId, itemName) {
  try {
    const answer = prompt(
      'تعداد خرید «' + (itemName || 'کالا') + '» را وارد کن:',
      '1'
    );

    if (answer === null) return;

    const quantity = Number(answer);

    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
      throw new Error('تعداد باید عددی بین ۱ تا ۱۰۰ باشد.');
    }

    storeMessage('در حال ثبت خرید...');

    const result = await callSocial('buyStoreItem', {
      itemId,
      quantity
    });

    if (!result || result.success !== true) {
      throw new Error(result?.message || 'خرید ناموفق بود.');
    }

    storeMessage(
      result.message ||
      'خرید با موفقیت انجام شد.'
    );

    await loadStoreData();
    await loadStoreTransactions();

  } catch (error) {
    console.error('Store purchase error:', error);
    storeMessage('خرید انجام نشد: ' + error.message);
  }
}

async function equipStoreItemUI(itemId) {
  try {
    storeMessage('در حال فعال‌سازی کالا...');

    const result = await callSocial('equipStoreItem', {
      itemId
    });

    if (!result || result.success !== true) {
      throw new Error(result?.message || 'فعال‌سازی ناموفق بود.');
    }

    storeMessage(result.message || 'کالا فعال شد.');
    await loadStoreData();

  } catch (error) {
    console.error('Equip item error:', error);
    storeMessage('فعال‌سازی انجام نشد: ' + error.message);
  }
}

async function giftStoreItemUI(itemId, itemName) {
  try {
    const targetUserId = prompt(
      'شناسه کاربری Appwrite بازیکن دریافت‌کننده را وارد کن:'
    );

    if (!targetUserId) return;

    const answer = prompt(
      'تعداد «' + itemName + '» برای هدیه:',
      '1'
    );

    if (answer === null) return;

    const quantity = Number(answer);

    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
      throw new Error('تعداد باید عددی بین ۱ تا ۱۰۰ باشد.');
    }

    storeMessage('در حال ارسال هدیه...');

    const result = await callSocial('giftStoreItem', {
      targetUserId: targetUserId.trim(),
      itemId,
      quantity
    });

    if (!result || result.success !== true) {
      throw new Error(result?.message || 'ارسال هدیه ناموفق بود.');
    }

    storeMessage(result.message || 'هدیه با موفقیت ارسال شد.');
    await loadStoreData();
    await loadStoreTransactions();

  } catch (error) {
    console.error('Gift item error:', error);
    storeMessage('ارسال هدیه انجام نشد: ' + error.message);
  }
}

async function loadStoreTransactions() {
  const root = $('storeTransactions');
  if (!root) return;

  try {
    const result = await callSocial('getStoreTransactions');

    if (!result || result.success !== true) {
      throw new Error(result?.message || 'دریافت تاریخچه ناموفق بود.');
    }

    const transactions = result.transactions || [];
    root.replaceChildren();

    if (!transactions.length) {
      root.textContent = 'هنوز تراکنشی ثبت نشده است.';
      return;
    }

    for (const transaction of transactions) {
      const row = document.createElement('div');
      row.className = 'player-card';
      row.style.margin = '8px 0';
      row.style.padding = '10px';

      const type = document.createElement('strong');
      const labels = {
        purchase: 'خرید',
        gift: 'هدیه',
        refund: 'بازگشت وجه'
      };

      type.textContent =
        labels[transaction.transactionType] ||
        transaction.transactionType ||
        'تراکنش';

      const detail = document.createElement('p');
      detail.className = 'small';
      detail.textContent =
        (transaction.itemName || 'کالا') +
        ' | تعداد: ' + storeNumber(transaction.quantity) +
        ' | مبلغ: ' + storeNumber(transaction.amount) + ' سکه';

      const date = document.createElement('p');
      date.className = 'small';

      const rawDate = transaction.$createdAt || transaction.createdAt;
      date.textContent = rawDate
        ? new Date(rawDate).toLocaleString('fa-IR')
        : '';

      row.append(type, detail, date);
      root.appendChild(row);
    }

  } catch (error) {
    console.error('Store transactions error:', error);
    root.textContent = 'خطا در دریافت تاریخچه: ' + error.message;
  }
}

/* SUPER ADMIN PANEL */

/* ساخت اتاق */
async function createRoom() {
  if (window.__mafiaCreatingRoom) return;

  const button = document.querySelector('button[onclick="createRoom()"]');
  const oldText = button?.textContent || 'ساخت اتاق';

  window.__mafiaCreatingRoom = true;

  if (button) {
    button.disabled = true;
    button.textContent = 'در حال ساخت اتاق...';
  }

  let roomId = '';

  try {
    requireSdk();

    if (!userId) {
      throw new Error('ابتدا وارد حساب شو.');
    }

    const mode = window.mafiaLobbyMode || 'friendly';
    const roomSettings = collectRoomSettings();
    const storedRoomSettings = await prepareRoomSettingsForStorage(roomSettings);
    if(mode==='professional'){
      const access=await callSocial('checkOfficialModerator');
      if(access?.authorized!==true)throw new Error('فقط گردانندگان رسمی و مدیر اصلی اجازه ساخت اتاق در لابی حرفه‌ای را دارند.');
      const progress=professionalProgressCache||await callSocial('getProgressHub');
      const profile=progress?.myProfile||{};
      if(Number(profile.level||1)<3)throw new Error('برای ساخت اتاق حرفه‌ای باید به سطح ۳ برسی.');
      roomSettings.minimumPlayerLevel=Math.max(3,Number(roomSettings.minimumPlayerLevel)||1);
    }
    roomSettings.lobbyMode=mode;
    let roomcode = '';
    const maxplayers = Number($('maxPlayers').value);
    if (!Number.isInteger(maxplayers) || maxplayers < 4 || maxplayers > 12) throw new Error('ظرفیت اتاق باید بین ۴ تا ۱۲ نفر باشد.');

    const scenario = $('scenario').value;
    if (scenario !== 'classic' && maxplayers < 10) throw new Error('برای سناریوهای مذاکره و تکاور حداقل ۱۰ بازیکن لازم است.');

    const phaseDuration = Number($('phaseDuration')?.value || 60);
    if (![30,45,60,90,120].includes(phaseDuration)) throw new Error('مدت مرحله انتخاب‌شده معتبر نیست.');

    if (mode === 'professional') {
      const created = await callSocial('createProfessionalRoom', { roomSettings, maxplayers, scenario, phaseDuration });
      if (!created?.success || !created.roomcode || !created.roomId) throw new Error(created?.message || 'ساخت امن اتاق حرفه‌ای ناموفق بود.');
      roomcode = created.roomcode;
      roomId = created.roomId;
    } else {
      roomcode = (roomSettings.privacy === 'private' ? 'R-' : roomSettings.privacy === 'invite' ? 'I-' : 'F-') +
        Math.random().toString(36).substring(2, 8).toUpperCase();
      const created = await db.createRow({
        databaseId: CFG.database, tableId: CFG.rooms, rowId: Appwrite.ID.unique(),
        data: {
          roomcode, hostId: userId, status: 'waiting', maxplayers,
          currentphase: 'lobby', scenario, assistantModeratorId: '',
          isPaused: false, phaseDuration, phaseStartedAt: new Date().toISOString(), winner: ''
        }
      });
      roomId = created.$id;
      try {
        await db.createRow({
          databaseId: CFG.database, tableId: CFG.messages, rowId: Appwrite.ID.unique(),
          data: { roomcode, userId, PlayerName: userName || getName(), content: JSON.stringify(storedRoomSettings),
            phase: 'lobby', messageType: 'room_settings', targetUserId: '', isRead: false }
        });
      } catch (settingsError) {
        console.warn('Room settings metadata could not be saved:', settingsError);
        if (roomSettings.privacy === 'private') {
          try {
            await db.deleteRow({
              databaseId: CFG.database,
              tableId: CFG.rooms,
              rowId: roomId
            });
          } catch (cleanupError) {
            console.error('Private room cleanup failed:', cleanupError);
          }
          throw new Error('تنظیمات امن اتاق خصوصی ذخیره نشد؛ برای جلوگیری از ورود بدون رمز، ساخت اتاق لغو شد.');
        }
      }
    }
    const joined = await enterRoom(roomcode);

    if (!joined) {
      // اتاق را به‌خاطر خطای موقت ورود حذف نکن؛ کد آن را به سازنده نشان بده
      // تا بتواند از مسیر «ورود با کد» دوباره وارد شود.
      throw new Error('اتاق ساخته شد اما ورود خودکار میزبان انجام نشد. کد اتاق: ' + roomcode + ' — از گزینه ورود با کد دوباره تلاش کن.');
    }

    say('اتاق با موفقیت ساخته شد. کد اتاق: ' + roomcode);

  } catch (error) {
    console.error('Create room error:', error);
    say('ساخت اتاق ناموفق بود: ' + (error?.message || 'خطای نامشخص'));
  } finally {
    window.__mafiaCreatingRoom = false;

    if (button) {
      button.disabled = false;
      button.textContent = oldText;
    }
  }
}

/* بستن خودکار اتاقی که پس از ۳۰ دقیقه هنوز شروع نشده است */
async function closeExpiredWaitingRoom(room) {
  if (!room || !room.$id) return false;
  const phase=String(room.currentphase||'lobby').toLowerCase();
  const status=String(room.status||'waiting').toLowerCase();
  if (phase!=='lobby' || status!=='waiting') return false;

  const createdAt=Date.parse(room.$createdAt||room.phaseStartedAt||'');
  if (!Number.isFinite(createdAt) || Date.now()-createdAt<ROOM_LOBBY_TIMEOUT_MS) return false;

  try {
    const playersResult=await db.listRows({
      databaseId:CFG.database,tableId:CFG.players,
      queries:[Appwrite.Query.equal('roomcode',room.roomcode),Appwrite.Query.limit(100)]
    });
    await Promise.allSettled((playersResult.rows||[]).map(player=>db.deleteRow({
      databaseId:CFG.database,tableId:CFG.players,rowId:player.$id
    })));
  } catch(error) {
    console.warn('Expired room player cleanup:',room.roomcode,error);
  }

  await db.updateRow({
    databaseId:CFG.database,tableId:CFG.rooms,rowId:room.$id,
    data:{status:'closed',currentphase:'closed',isPaused:true}
  });
  return true;
}

function startLobbyExpiryWatch() {
  if(lobbyExpiryInterval){clearInterval(lobbyExpiryInterval);lobbyExpiryInterval=null;}
  if(currentPhase!=='lobby'||!currentRoomCreatedAt||!currentRoomDocumentId)return;

  const update=async()=>{
    if(!currentRoom||currentPhase!=='lobby'){
      clearInterval(lobbyExpiryInterval);lobbyExpiryInterval=null;return;
    }
    const remaining=Math.max(0,ROOM_LOBBY_TIMEOUT_MS-(Date.now()-currentRoomCreatedAt));
    const label=$('roomStatus');
    if(label){
      const minutes=String(Math.floor(remaining/60000)).padStart(2,'0');
      const seconds=String(Math.floor((remaining%60000)/1000)).padStart(2,'0');
      label.textContent=remaining>0
        ? 'وضعیت: لابی | مهلت شروع: '+minutes+':'+seconds
        : 'مهلت شروع تمام شد؛ اتاق در حال بسته‌شدن است...';
    }
    if(remaining>0)return;

    clearInterval(lobbyExpiryInterval);lobbyExpiryInterval=null;
    try{
      await closeExpiredWaitingRoom({
        $id:currentRoomDocumentId,roomcode:currentRoom,status:'waiting',
        currentphase:'lobby',phaseStartedAt:new Date(currentRoomCreatedAt).toISOString()
      });
    }catch(error){console.warn('Automatic room closure failed:',error);}
    stopRoomLoops();
    currentRoom='';
    currentRoomDocumentId='';
    currentRoomCreatedAt=0;
    $('game')?.classList.add('hidden');
    $('entry')?.classList.remove('hidden');
    $('mainMenu')?.classList.remove('hidden');
    say('این اتاق تا ۳۰ دقیقه شروع نشد و به‌صورت خودکار بسته شد.');
  };
  lobbyExpiryInterval=setInterval(update,1000);
  update();
}

/* ورود با کد اتاق */
async function joinRoom() {
  const input = $('roomCode');
  const code = input ? input.value.trim().toUpperCase() : '';

  if (!code) {
    say('کد اتاق را وارد کن.');
    return;
  }

  await enterRoom(code);
}

/* ورود به اتاق */
async function enterRoom(code) {
  try {
    requireSdk();

    if (!userId) {
      throw new Error('ابتدا وارد حساب شو.');
    }

    code = String(code || '').trim().toUpperCase();

    if (!code) {
      throw new Error('کد اتاق معتبر نیست.');
    }

    if (currentRoom && currentRoom !== code) {
      throw new Error('ابتدا از اتاق فعلی خارج شو.');
    }

    const roomResult = await db.listRows({
      databaseId: CFG.database,
      tableId: CFG.rooms,
      queries: [
        Appwrite.Query.equal('roomcode', code),
        Appwrite.Query.limit(1)
      ]
    });

    if (!roomResult.rows.length) {
      throw new Error('اتاق پیدا نشد.');
    }

    const room = roomResult.rows[0];

    if (await closeExpiredWaitingRoom(room)) {
      throw new Error('مهلت ۳۰ دقیقه‌ای شروع اتاق تمام شده و اتاق بسته شده است.');
    }
    if (room.status === 'closed' || room.status === 'finished') {
      throw new Error('این اتاق بسته شده است.');
    }

    let roomMeta={};
    try{
      const metaRows=await db.listRows({databaseId:CFG.database,tableId:CFG.messages,queries:[Appwrite.Query.equal('roomcode',code),Appwrite.Query.equal('messageType','room_settings'),Appwrite.Query.limit(1)]});
      if(metaRows.rows?.[0]?.content)roomMeta=JSON.parse(metaRows.rows[0].content);
    }catch(metaError){console.warn('Room access metadata unavailable:',metaError)}
    const isPrivateRoom=roomMeta.privacy==='private'||code.startsWith('R-');
    if(isPrivateRoom){
      const password=window.prompt('این اتاق خصوصی است. رمز ورود را وارد کن:');
      if(password===null)throw new Error('ورود به اتاق خصوصی لغو شد.');
      await callSocial('verifyRoomAccess',{roomcode:code,password});
    }
    const professionalRoom=roomMeta.lobbyMode==='professional'||code.startsWith('P-');
    const requiredLevel=professionalRoom?Math.max(3,Number(roomMeta.minimumPlayerLevel)||3):Math.max(1,Number(roomMeta.minimumPlayerLevel)||1);
    if(professionalRoom){
      let progress=professionalProgressCache;
      if(!progress){const response=await callSocial('getProgressHub');progress=response?.myProfile||{};professionalProgressCache=progress}
      const playerLevel=Math.max(1,Number(progress?.level)||1);
      if(playerLevel<requiredLevel)throw new Error('ورود به این اتاق نیازمند سطح '+requiredLevel+' است. سطح فعلی شما: '+playerLevel);
    }else if(requiredLevel>1){
      let progress=professionalProgressCache;
      if(!progress){const response=await callSocial('getProgressHub');progress=response?.myProfile||{};professionalProgressCache=progress}
      if(Math.max(1,Number(progress?.level)||1)<requiredLevel)throw new Error('حداقل سطح لازم برای این اتاق '+requiredLevel+' است.');
    }

    const existingResult = await db.listRows({
      databaseId: CFG.database,
      tableId: CFG.players,
      queries: [
        Appwrite.Query.equal('roomcode', code),
        Appwrite.Query.equal('UserId', userId),
        Appwrite.Query.limit(1)
      ]
    });

    let playerRowId = '';
    let playerReady = false;

    if (!existingResult.rows.length) {
      if (room.status !== 'waiting') {
        throw new Error('بازی شروع شده و ورود بازیکن جدید ممکن نیست.');
      }

      const playersResult = await db.listRows({
        databaseId: CFG.database,
        tableId: CFG.players,
        queries: [
          Appwrite.Query.equal('roomcode', code),
          Appwrite.Query.limit(100)
        ]
      });

      const maxPlayers = Number(room.maxplayers) || 10;

      if (playersResult.rows.length >= maxPlayers) {
        throw new Error('ظرفیت اتاق تکمیل است.');
      }

      const playerName = (userName || getName() || 'بازیکن').trim();

      const playerData = {
        roomcode: code,
        PlayerName: playerName,
        UserId: userId,
        isReady: true,
        isAlive: true,
        isSilenced: false,
        canVote: true,
        hasSpoken: false,
        isModerator: room.hostId === userId
      };

      // avatarFileId در بعضی نسخه‌های جدول players هنوز ایجاد نشده است.
      // ابتدا با فیلد آواتار تلاش می‌کنیم و در صورت ناسازگاری schema بدون آن ادامه می‌دهیم.
      if (savedAvatarRef) playerData.avatarFileId = savedAvatarRef;
      let playerRow;
      try {
        playerRow = await db.createRow({
          databaseId: CFG.database,
          tableId: CFG.players,
          rowId: Appwrite.ID.unique(),
          data: playerData
        });
      } catch (createPlayerError) {
        if (!Object.prototype.hasOwnProperty.call(playerData, 'avatarFileId')) throw createPlayerError;
        console.warn('Player avatar column unavailable; retrying without avatarFileId:', createPlayerError);
        delete playerData.avatarFileId;
        playerRow = await db.createRow({
          databaseId: CFG.database,
          tableId: CFG.players,
          rowId: Appwrite.ID.unique(),
          data: playerData
        });
      }

      playerRowId = playerRow.$id;
      playerReady = true;

    } else {
      const existingPlayer = existingResult.rows[0];

      playerRowId = existingPlayer.$id;
      playerReady = true;

      const updates = {};
      if (existingPlayer.isReady !== true) updates.isReady = true;
      const correctName = (userName || getName() || 'بازیکن').trim();

      // سازنده اتاق همیشه گرداننده اصلی همان اتاق باقی می‌ماند.
      if (room.hostId === userId && existingPlayer.isModerator !== true) {
        updates.isModerator = true;
      }

      if (existingPlayer.PlayerName !== correctName) {
        updates.PlayerName = correctName;
      }

      if (
        savedAvatarRef &&
        existingPlayer.avatarFileId !== savedAvatarRef
      ) {
        updates.avatarFileId = savedAvatarRef;
      }

      if (Object.keys(updates).length) {
        const avatarUpdate = updates.avatarFileId;
        delete updates.avatarFileId;
        if (Object.keys(updates).length) {
          await db.updateRow({
            databaseId: CFG.database,
            tableId: CFG.players,
            rowId: playerRowId,
            data: updates
          });
        }
        if (avatarUpdate) {
          try {
            await db.updateRow({
              databaseId: CFG.database,
              tableId: CFG.players,
              rowId: playerRowId,
              data: { avatarFileId: avatarUpdate }
            });
          } catch (avatarError) {
            console.warn('Player avatar column unavailable; keeping room entry:', avatarError);
          }
        }
      }
    }

    myPlayerRow = playerRowId;
    ready = playerReady;

    currentRoom = code;
    currentRoomDocumentId = room.$id || '';
    currentRoomCreatedAt = Date.parse(room.$createdAt || room.phaseStartedAt || '') || 0;
    currentHost = room.hostId || '';
    isModerator = currentHost === userId;
    currentPhase = room.currentphase || 'lobby';
    currentSpeakerId = room.currentSpeakerId || '';

    $('entry').classList.add('hidden');
    $('game').classList.remove('hidden');
    applyScenarioRoomBackground(room.scenario);

    $('currentRoomLabel').textContent = code;
    $('roomStatus').textContent = 'وضعیت: ' + room.status;

    await refreshPlayers();
    await refreshGameState();

    if (!['finished', 'closed'].includes(currentPhase)) {
      startRoomLoops();
    }

    return true;

  } catch (error) {
    console.error('Enter room error:', error);

    say('ورود به اتاق ناموفق بود: ' + (error?.message || 'خطای نامشخص'));

    return false;
  }
}




   /* نمایش اتاق‌های عمومی */
async function loadPublicRooms() {
  const container = $('publicRooms');
  if (!container) return;
  while(lobbyCountdownIntervals.length) clearInterval(lobbyCountdownIntervals.pop());

  try {
    requireSdk();
    container.textContent = 'در حال دریافت اتاق‌ها...';
       
    const result = await db.listRows({
      databaseId: CFG.database,
      tableId: CFG.rooms,
      queries: [
        Appwrite.Query.equal('status','waiting'),
        Appwrite.Query.limit(50)
      ]
    });

    const mode = window.mafiaLobbyMode || 'friendly';

    const rooms = (result.rows || []).filter(room => {
      const code = (room.roomcode || '').toUpperCase();

      // اتاق‌های خصوصی و دعوتی در فهرست عمومی نمایش داده نمی‌شوند.
      if (code.startsWith('R-') || code.startsWith('I-')) return false;
      if (mode === 'professional') return code.startsWith('P-');
      // سازگاری با اتاق‌های قدیمی که پیش از پیشوند F- ساخته شده‌اند.
      return code.startsWith('F-') || (!/^(P-|R-|I-)/.test(code));
    });

    container.replaceChildren();

    if(!rooms.length){
      const empty = document.createElement('div');
      empty.className = 'room-empty';
      empty.textContent = '♛ هنوز اتاقی در این لابی ساخته نشده است. اولین اتاق را تو بساز!';
      container.append(empty);
      return;
    }

    // هر اتاقی که پس از ۳۰ دقیقه هنوز در مرحله لابی باشد، بسته می‌شود.
    const roomData = await Promise.all(
      rooms.slice(0,50).map(async room => {
        try{
          if(await closeExpiredWaitingRoom(room)) return null;
          const playersResult = await db.listRows({
            databaseId: CFG.database,
            tableId: CFG.players,
            queries: [
              Appwrite.Query.equal('roomcode', room.roomcode),
              Appwrite.Query.limit(100)
            ]
          });
          const players = playersResult.rows || [];
          const host = players.find(p => p.UserId === room.hostId);
          const assistant = room.assistantModeratorId
            ? players.find(p => p.UserId === room.assistantModeratorId)
            : null;
          const createdAt = Date.parse(room.$createdAt || room.phaseStartedAt || '');
          return {
            room,
            hostName: host?.PlayerName || assistant?.PlayerName || room.hostName || 'گرداننده اتاق',
            playerCount: players.length,
            expiresAt: Number.isFinite(createdAt) ? createdAt + ROOM_LOBBY_TIMEOUT_MS : 0
          };
        }catch(error){
          console.warn('Room player lookup:', room.roomcode, error);
          return {room,hostName:'گرداننده اتاق',playerCount:0,expiresAt:0};
        }
      })
    );

    // وجود ردیف بازیکن میزبان شرط نمایش اتاق نیست؛ اتاق‌های فعال پنهان نمی‌شوند.
    const visibleRoomData = roomData.filter(Boolean);

    if (!visibleRoomData.length) {
      const empty = document.createElement('div');
      empty.className = 'room-empty';
      empty.textContent = '♛ هنوز اتاق فعالی در این لابی ساخته نشده است. اولین اتاق را تو بساز!';
      container.replaceChildren(empty);
      return;
    }

    const scenarioLabels = {
      classic: 'کلاسیک',
      commando: 'تکاور',
      negotiation: 'مذاکره'
    };

    for(const item of visibleRoomData){
      const room = item.room;
      const scenario = SCENARIO_INFO[room.scenario] || SCENARIO_INFO.classic;
      const maxPlayers = Number(room.maxplayers || 0);

      const card = document.createElement('article');
      card.className = 'room-card luxury-room';

      // تصویر اختصاصی سناریو
      const imageArea = document.createElement('div');
      imageArea.className = 'room-scenario-image';

      const image = document.createElement('img');
      image.src = scenario.image;
      image.alt = scenario.alt;
      image.loading = 'lazy';

      image.onerror = () => {
        image.style.display = 'none';
        imageArea.style.background =
          'linear-gradient(145deg,#49351e,#080808)';
      };

      const scenarioTag = document.createElement('div');
      scenarioTag.className = 'room-scenario-tag';
      scenarioTag.textContent = scenario.icon + ' ' + scenario.label;

      imageArea.append(image, scenarioTag);

      // اطلاعات اتاق
      const content = document.createElement('div');
      content.className = 'room-card-content';

      const hostName = document.createElement('div');
      hostName.className = 'room-host';

      const crown = document.createElement('span');
      crown.className = 'room-host-crown';
      crown.textContent = '♛';

      const hostText = document.createElement('span');
      hostText.textContent = item.hostName;

      hostName.append(crown, hostText);

      const status = document.createElement('div');
      status.className = 'room-waiting';
      status.textContent = '● در انتظار بازیکن';

      const details = document.createElement('div');
      details.className = 'room-details';

      const playerChip = document.createElement('span');
      playerChip.className = 'room-detail-chip';
      playerChip.textContent =
        '♟ ' + item.playerCount + ' / ' + maxPlayers + ' نفر';

      const scenarioChip = document.createElement('span');
      scenarioChip.className = 'room-detail-chip';
      scenarioChip.textContent = 'سناریو: ' + scenario.label;

      const expiryChip = document.createElement('span');
      expiryChip.className = 'room-detail-chip';
      expiryChip.style.color = '#e9bd68';
      let countdown=null;
      const updateExpiryChip = () => {
        if(!item.expiresAt){expiryChip.textContent='⏳ مهلت شروع: ۳۰ دقیقه';return;}
        const remaining=Math.max(0,item.expiresAt-Date.now());
        const mm=String(Math.floor(remaining/60000)).padStart(2,'0');
        const ss=String(Math.floor((remaining%60000)/1000)).padStart(2,'0');
        expiryChip.textContent='⏳ مهلت شروع: '+mm+':'+ss;
        if(remaining<=0){
          if(countdown)clearInterval(countdown);
          loadPublicRooms();
        }
      };
      countdown=setInterval(updateExpiryChip,1000);
      updateExpiryChip();
      lobbyCountdownIntervals.push(countdown);

      details.append(playerChip, scenarioChip, expiryChip);

      const code = document.createElement('div');
      code.className = 'room-code';
      code.textContent = 'کد اتاق: ' + room.roomcode;

      const enterButton = document.createElement('button');
      enterButton.className = 'room-enter-button';
      const roomIsFull = item.playerCount >= maxPlayers;

enterButton.textContent = roomIsFull
  ? 'ظرفیت تکمیل است'
  : 'ورود به اتاق  ←';

enterButton.disabled = roomIsFull;

if (!roomIsFull) {
  enterButton.onclick = () => enterRoom(room.roomcode);
}

      content.append(
        hostName,
        status,
        details,
        code,
        enterButton
      );

      card.append(imageArea, content);
      container.append(card);
    }

  }catch(error){
    console.error('Public rooms error:', error);
    container.textContent =
      'خطا در دریافت اتاق‌ها: ' + error.message;
  }
}

// نمایش عکس پروفایل بازیکن

/* بازیکنان و آمادگی */


async function refreshPlayers(){
 if(!currentRoom)return;

 try{
  const r=await db.listRows({
   databaseId:CFG.database,
   tableId:CFG.players,
   queries:[
    Appwrite.Query.equal('roomcode',currentRoom),
    Appwrite.Query.limit(100)
   ]
  });

  roomPlayers=r.rows||[];

  let roomCapacity=10;
  try{
   const roomInfo=await db.listRows({
    databaseId:CFG.database,tableId:CFG.rooms,
    queries:[Appwrite.Query.equal('roomcode',currentRoom),Appwrite.Query.limit(1)]
   });
   if(roomInfo.rows?.[0]?.maxplayers)roomCapacity=Math.max(4,Math.min(12,Number(roomInfo.rows[0].maxplayers)||10));
  }catch(capacityError){console.warn('Room capacity lookup:',capacityError)}

  const me=roomPlayers.find(p=>p.UserId===userId);
  // صندلی‌ها باید حتی پیش از پیوستن بازیکن هم نمایش داده شوند.
  myPlayerRow=me?.$id||null;
  ready=!!me?.isReady;

  const list=$('players');

  if(list){
   list.innerHTML='';

   // میزبان روی صندلی اختصاصی گرداننده نمایش داده می‌شود؛
  // بنابراین در فهرست صندلی‌های بازیکنان تکرار نمی‌شود.
  const seatedPlayers=roomPlayers.filter(p=>p.UserId!==currentHost);
  seatedPlayers.forEach((p,index)=>{
    const name=p.PlayerName||'بازیکن';
    const initial=Array.from(name.trim())[0]||'♟';
    const alive=p.isAlive===false;

    const li=document.createElement('li');
    li.className='royal-player-card';
    li.dataset.userId=p.UserId;
    if(alive)li.classList.add('is-out');

    const avatar=document.createElement('div');
    avatar.className='royal-player-avatar';

    renderPlayerAvatar(
     avatar,
     p.avatarFileId,
     initial
    );

    const info=document.createElement('div');
    info.className='royal-player-info';

    const playerName=document.createElement('span');
    playerName.className='royal-player-name';
    playerName.textContent=name;

    const state=document.createElement('span');
    state.className='royal-player-state';

    if(alive){
     state.textContent='حذف‌شده';
    }else if(p.isReady){
     state.textContent='آماده ورود به بازی';
    }else{
     state.textContent='در انتظار آمادگی';
    }

    const number=document.createElement('span');
    number.className='royal-player-number';
    number.textContent=String(index+1).padStart(2,'0');

    info.append(playerName,state);
    li.append(avatar,info,number);
    list.append(li);
   });

   const emptySeats=Math.max(0,roomCapacity-1-seatedPlayers.length);
   for(let seat=0;seat<emptySeats;seat++){
    const li=document.createElement('li');
    li.className='royal-player-card royal-empty-seat';
    li.setAttribute('aria-label','صندلی خالی شماره '+(seatedPlayers.length+seat+2));
    const avatar=document.createElement('div');
    avatar.className='royal-player-avatar';
    avatar.textContent='🪑';
    const info=document.createElement('div');
    info.className='royal-player-info';
    const playerName=document.createElement('span');
    playerName.className='royal-player-name';
    playerName.textContent='صندلی خالی';
    const state=document.createElement('span');
    state.className='royal-player-state';
    state.textContent='آماده پذیرش بازیکن';
    info.append(playerName,state);
    const number=document.createElement('span');
    number.className='royal-player-number';
    number.textContent=String(seatedPlayers.length+seat+2).padStart(2,'0');
    li.append(avatar,info,number);
    list.append(li);
   }
  }

  // نام گرداننده در جایگاه مرکزی؛ عکس بالای صفحه متعلق به بازیکن فعلی است.
  const host=roomPlayers.find(p=>String(p.UserId)===String(currentHost));
  const self=roomPlayers.find(p=>String(p.UserId)===String(userId));
  const moderatorName=$('moderatorName');
  const moderatorAvatar=$('moderatorAvatar');

  if(host && moderatorName){
   moderatorName.textContent=host.PlayerName||'گرداننده';
  }else if(moderatorName){
   moderatorName.textContent='در انتظار گرداننده';
  }

  if(moderatorAvatar){
   const selfName=self?.PlayerName||userName||getName()||'بازیکن';
   const selfAvatar=self?.avatarFileId||savedAvatarRef||'';
   renderPlayerAvatar(
    moderatorAvatar,
    selfAvatar,
    Array.from(String(selfName).trim())[0]||'♟'
   );
   moderatorAvatar.setAttribute('aria-label','عکس پروفایل '+selfName);
  }

  const count=document.querySelector('#game .royal-player-count');

  if(count){
   count.textContent=roomPlayers.length+' / '+roomCapacity+' بازیکن';
  }



 }catch(e){
  console.error('Refresh players error:',e);
  say('خطا در دریافت بازیکنان: '+e.message);
 }
}
async function startGame(){
 try{
  const r=await callRole('startGame');
  say(r.message||'بازی شروع شد.');
  await refreshGameState();
 }catch(e){say('شروع بازی ناموفق بود: '+e.message)}
}

/* به‌روزرسانی و تایمر */


function startRoomLoops() {
  stopRoomLoops();

  refreshInterval = setInterval(async () => {
    if (!currentRoom || refreshing) return;

    refreshing = true;

    try {
      await refreshPlayers();
await refreshGameState();

if (['finished', 'closed'].includes(currentPhase)) {
  stopRoomLoops();
  return;
}

await loadChat();
await loadNarration();
    } catch (e) {
      console.warn('Room refresh error:', e);
    } finally {
      refreshing = false;
    }
  }, 4000);

  timerInterval = setInterval(tickTimer, 1000);
  startLobbyExpiryWatch();
}

function stopRoomLoops(){
 if(refreshInterval){clearInterval(refreshInterval);refreshInterval=null}
 if(timerInterval){clearInterval(timerInterval);timerInterval=null}
 if(lobbyExpiryInterval){clearInterval(lobbyExpiryInterval);lobbyExpiryInterval=null}
}

function tickTimer(){
 if(!currentRoom||['lobby','finished','closed'].includes(currentPhase)||isPaused)return;
 if(secondsLeft>0){secondsLeft--;$('timer').textContent=secondsLeft}
 if(secondsLeft<=0&&isModerator&&!advancingPhase)advancePhase();
}
function renderVictoryPanel(room) {
  const panel = $('royalVictoryPanel');
  if (!panel) return;

  const finished =
    room.status === 'finished' ||
    room.currentphase === 'finished';

  panel.classList.toggle('hidden', !finished);

  if (!finished) return;

  const winner = String(room.winner || '').toLowerCase();

const titles = {
  mafia: 'پیروزی خانواده مافیا',
  citizens: 'پیروزی شهروندان',
  independent: 'پیروزی گروه مستقل',
  draw: 'بازی بدون برنده پایان یافت'
};

const messages = {
  mafia: 'قدرت خانواده مافیا بر شهر غلبه کرد.',
  citizens: 'شهروندان موفق به نابودی خانواده مافیا شدند.',
  independent: 'مافیا حذف شد و بازیکنان مستقل زنده پیروز شدند.',
  draw: 'تمام بازیکنان از بازی خارج شدند و هیچ تیمی برنده نشد.'
};

  $('victoryTitle').textContent =
    titles[winner] || 'بازی به پایان رسید';

  $('victoryMessage').textContent =
    messages[winner] || 'نتیجه بازی ثبت شده است.';

  const all = roomPlayers || [];
  const alive = all.filter(p => p.isAlive !== false);
  const eliminated = all.filter(p => p.isAlive === false);

  $('victoryTotal').textContent = all.length;
  $('victoryAlive').textContent = alive.length;
  $('victoryOut').textContent = eliminated.length;

  const list = $('victoryPlayers');
  list.replaceChildren();

  alive.forEach(player => {
    const item = document.createElement('div');
    item.className = 'victory-player';

    const name = document.createElement('span');
    name.textContent = player.PlayerName || 'بازیکن';

    const status = document.createElement('strong');
    status.textContent = '♛ زنده';

    item.append(name, status);
    list.append(item);
  });
}
/* راوی هوشمند: فقط رویدادهای عمومی را روایت می‌کند و نقش‌ها/اقدامات مخفی را افشا نمی‌کند. */
async function publishNarration(message){
 if(!currentRoom||!message||!isModerator||narratorBusy)return;
 narratorBusy=true;
 try{
  await db.createRow({databaseId:CFG.database,tableId:CFG.messages,rowId:Appwrite.ID.unique(),data:{roomcode:currentRoom,userId,PlayerName:'راوی هوشمند',content:String(message).slice(0,500),phase:currentPhase,messageType:'narrator',targetUserId:'',isRead:false}});
 }catch(e){console.warn('Narrator event save failed:',e)}
 finally{narratorBusy=false}
}
async function loadNarration(){
 if(!currentRoom)return;
 try{
  const r=await db.listRows({databaseId:CFG.database,tableId:CFG.messages,queries:[Appwrite.Query.equal('roomcode',currentRoom),Appwrite.Query.equal('messageType','narrator'),Appwrite.Query.limit(60)]});
  const rows=(r.rows||[]).sort((a,b)=>String(a.$createdAt||'').localeCompare(String(b.$createdAt||'')));
  const feed=$('narratorFeed');if(!feed)return;
  feed.replaceChildren();
  if(!rows.length){feed.innerHTML='<div class="mafia-narrator-empty">هنوز گزارشی ثبت نشده است.</div>';$('narratorLatest').textContent='راوی در انتظار آغاز ماجراست...';return}
  rows.forEach(row=>{const item=document.createElement('div');item.className='mafia-narrator-item';const time=document.createElement('time');const d=new Date(row.$createdAt||Date.now());time.textContent=d.toLocaleTimeString('fa-IR',{hour:'2-digit',minute:'2-digit'});const body=document.createElement('span');body.textContent=row.content||'';item.append(time,body);feed.append(item)});
  $('narratorLatest').textContent=rows[rows.length-1].content||'گزارش بازی';
  feed.scrollTop=feed.scrollHeight;
 }catch(e){console.warn('Narrator feed:',e)}
}
async function observeNarratorState(room){
 const players=roomPlayers.map(p=>({id:p.UserId,name:p.PlayerName||'بازیکن',alive:p.isAlive!==false,ready:!!p.isReady})).sort((a,b)=>a.id.localeCompare(b.id));
 const next={phase:room.currentphase||'lobby',status:room.status||'',paused:room.isPaused===true,speaker:room.currentSpeakerId||'',players};
 if(!narratorSnapshot){narratorSnapshot=next;await loadNarration();return}
 const prev=narratorSnapshot;narratorSnapshot=next;
 const events=[];
 if(prev.status!=='active'&&next.status==='active')events.push('بازی آغاز شد؛ شهر وارد ماجرای امشب می‌شود.');
 if(prev.phase!==next.phase){
  const labels={lobby:'لابی انتظار',night:'شب فرا رسیده است؛ شهر در سکوت فرو می‌رود.',discussion:'روز آغاز شد؛ زمان گفت‌وگوی بازیکنان است.',voting:'زمان رأی‌گیری فرا رسیده است.',defense:'بازیکن منتخب یک دقیقه فرصت دفاع دارد.',finalVoting:'رأی‌گیری نهایی برای خروج آغاز شد.',finished:'بازی به پایان رسید.'};
  events.push(labels[next.phase]||('مرحله بازی تغییر کرد: '+phaseLabel(next.phase)));
 }
 const before=new Map(prev.players.map(p=>[p.id,p])),after=new Map(next.players.map(p=>[p.id,p]));
 for(const p of players){if(!before.has(p.id))events.push(p.name+' وارد لابی شد.');else{const old=before.get(p.id);if(old.ready!==p.ready)events.push(p.name+(p.ready?' آماده بازی شد.':' آمادگی خود را لغو کرد.'));if(old.alive&&!p.alive)events.push(p.name+' از بازی حذف شد.');}}
 for(const p of prev.players){if(!after.has(p.id))events.push(p.name+' اتاق را ترک کرد.');}
 if(prev.paused!==next.paused)events.push(next.paused?'بازی موقتاً متوقف شد.':'بازی دوباره ادامه پیدا کرد.');
 if(prev.speaker!==next.speaker&&next.speaker){const p=players.find(x=>x.id===next.speaker);if(p)events.push('نوبت صحبت به '+p.name+' رسید.');}
 for(const event of events)await publishNarration(event);
 if(events.length)await loadNarration();
}

async function refreshGameState(){
 if(!currentRoom)return;
 try{
  const r=await db.listRows({
   databaseId:CFG.database,tableId:CFG.rooms,
   queries:[Appwrite.Query.equal('roomcode',currentRoom),Appwrite.Query.limit(1)]
  });
  if(!r.rows.length)throw new Error('اطلاعات اتاق پیدا نشد.');
  const room=r.rows[0];
  if(room.status==='closed'){
   await resetRoomView('میزبان اتاق را بسته است.');
   return;
  }

  currentHost=room.hostId||'';
  currentPhase=room.currentphase||'lobby';
  
const royalRoom = document.querySelector('#game .royal-room');

if(royalRoom){
  
royalRoom.classList.remove(
  'royal-night',
  'royal-day',
  'royal-voting',
  'royal-defense',
  'royal-lobby',
  'royal-finished'
);


  const phaseThemes = {
  night: 'royal-night',
  discussion: 'royal-day',
  voting: 'royal-voting',
  finalVoting: 'royal-voting',
  defense: 'royal-defense',
  lobby: 'royal-lobby',
  finished: 'royal-finished'
};


  royalRoom.classList.add(
    phaseThemes[currentPhase] || 'royal-lobby'
  );
}


  currentSpeakerId=room.currentSpeakerId||'';
  isPaused=room.isPaused===true;

  const me=roomPlayers.find(p=>p.UserId===userId);
  isModerator=currentHost===userId||room.assistantModeratorId===userId||me?.isModerator===true;
  await observeNarratorState(room);

  $('roomStatus').textContent='وضعیت: '+room.status;
$('phaseName').textContent=phaseLabel(currentPhase);

if (room.status === 'finished') {
  await refreshPlayers();
}

renderVictoryPanel(room);
$('gamePanel').classList.toggle(
  'hidden',
  !['active', 'finished'].includes(room.status)
);
  $('startButton').classList.toggle('hidden',!isModerator||currentPhase!=='lobby'||room.status!=='waiting');
  $('moderatorArea').classList.toggle('hidden',!isModerator||room.status!=='active');
  $('pauseStatus').textContent=isPaused?'بازی متوقف شده است.':'';

  if(room.status==='active'){
   const duration=Number(room.phaseDuration||60);
   const started=Date.parse(room.phaseStartedAt||'');

   if(isPaused)secondsLeft=duration;
   else if(Number.isFinite(started))
    secondsLeft=Math.max(0,duration-Math.floor((Date.now()-started)/1000));
   else secondsLeft=duration;

   $('timer').textContent=isPaused?'متوقف':secondsLeft;

   if(currentPhase!==lastPhase){
    lastPhase=currentPhase;
    myRole='';
    $('myRole').classList.add('hidden');
    await loadMyRole();
   }

   const state=await callRole('getState');
   currentDefenseTargetId=state?.room?.defenseTargetId||'';
   hasNightWeapon=state?.hasGun===true;
  }else{
   $('timer').textContent='۶۰';
   secondsLeft=60;
   hasNightWeapon=false;
  }

  renderActions();

  if((currentPhase==='lobby'||currentPhase==='discussion')&&!isPaused)
   await ensureVoiceConnection();
  else if(voiceRoomClient||pttHeld||voiceConnecting){
   await disconnectVoice();
   voiceStatus('ارتباط صوتی در این مرحله غیرفعال است.');
  }
  updateVoiceButton();
  if (
  room.status === 'finished' ||
  currentPhase === 'finished'
) {
  stopRoomLoops();
}
 }catch(e){
  console.error(e);
  say('خطا در دریافت وضعیت بازی: '+e.message);
 }
}


async function loadMyRole(){
 try{
  const r = await callRole('myRole');
  if(!r || !r.role) return;

  myRole = r.role;

  const card = $('myRole');
  const name = $('roleName');
  const description = $('roleDescription');

  if(!card || !name || !description) return;

  card.classList.remove(
   'role-mafia',
   'role-town',
   'role-independent',
   'role-special'
  );

  const mafiaRoles = [
   'godfather',
   'mafia',
   'negotiator'
  ];

  const townRoles = [
   'citizen',
   'doctor',
   'detective',
   'guard',
   'journalist',
   'armored',
   'commando',
   'gunner',
   'sniper',
   'nato',
   'hostage_taker'
  ];

  if(mafiaRoles.includes(myRole)){
   card.classList.add('role-mafia');
  }else if(townRoles.includes(myRole)){
   card.classList.add('role-town');
  }else if(myRole === 'independent'){
   card.classList.add('role-independent');
  }else{
   card.classList.add('role-special');
  }

  name.textContent = roleLabel(myRole);
  description.textContent =
   ROLE_HELP[myRole] || 'نقش محرمانه شما در این بازی';

  card.classList.remove('hidden');

 }catch(e){
  console.warn('Role:',e.message);
 }
}


/* ساخت کنترل‌های عملیات */
function createPlayerSelect(id,players,placeholder){
 const s=document.createElement('select');
 s.id=id;
 const first=document.createElement('option');
 first.value='';
 first.textContent=placeholder;
 s.append(first);
 for(const p of players){
  const o=document.createElement('option');
  o.value=p.UserId;
  o.textContent=p.PlayerName||'بازیکن';
  s.append(o);
 }
 return s;
}

function addActionButton(area,label,callback,secondary=false){
 const b=document.createElement('button');
 b.className='wide'+(secondary?' secondary':'');
 b.textContent=label;
 b.onclick=callback;
 area.append(b);
 return b;
}

function addNote(area,text){
 const d=document.createElement('div');
 d.className='action-note';
 d.textContent=text;
 area.append(d);
}



function renderActions(){
 const area=$('actionArea');
 if(!area)return;
 area.innerHTML='';

 const alive=roomPlayers.filter(p=>p.isAlive!==false);
 const targets=alive.filter(p=>p.UserId!==userId);

 if(currentPhase==='discussion'){
  const speaker=roomPlayers.find(p=>p.UserId===currentSpeakerId);

  addNote(
   area,
   'گوینده فعلی: '+(speaker?.PlayerName||'تعیین نشده')
  );

  if(!speaker){
   addNote(area,'هنوز گوینده‌ای برای این نوبت مشخص نشده است.');
  }else if(currentSpeakerId===userId){
   addNote(area,'شما گوینده فعلی هستید؛ درخواست‌های صحبت را بررسی کنید.');
  }else{
   area.append(
    createPlayerSelect(
     'speakTarget',
     [speaker],
     'درخواست نوبت از گوینده فعلی'
    )
   );
   addActionButton(
    area,
    'ارسال درخواست صحبت',
    requestSpeakFromUI
   );
  }

  const list=document.createElement('div');
  list.id='speakRequestsList';
  list.className='small';
  area.append(list);

  loadSpeakRequests();

 }else if(currentPhase==='night'){
  renderNightControls(area,targets);

 }else if(currentPhase==='voting'){
  area.append(createPlayerSelect('actionTarget',targets,'بازیکن موردنظر برای رأی'));
  addActionButton(area,'ثبت رأی خروج',submitVote);
  const list=document.createElement('div');
  list.id='phaseVotesList';
  list.className='small';
  area.append(list);
  loadPhaseVotes();

 }else if(currentPhase==='defense'){
  const p=roomPlayers.find(x=>x.UserId===currentDefenseTargetId);
  addNote(area,(p?.PlayerName||'بازیکن انتخاب‌شده')+'؛ زمان دفاعیه یک دقیقه‌ای.');

 }else if(currentPhase==='finalVoting'){
  const p=roomPlayers.find(x=>x.UserId===currentDefenseTargetId);
  addNote(area,'رأی خروج نهایی برای: '+(p?.PlayerName||'بازیکن انتخاب‌شده'));
  addActionButton(area,'ثبت رأی خروج نهایی',submitFinalVote);
  const list=document.createElement('div');
  list.id='phaseVotesList';
  list.className='small';
  area.append(list);
  loadPhaseVotes();

  }else{
   area.textContent='در این مرحله اقدام ویژه‌ای لازم نیست.';
  }
}
function renderNightControls(area,targets){
 const me=roomPlayers.find(p=>p.UserId===userId);
 if(!me||me.isAlive===false){addNote(area,'بازیکن حذف‌شده امکان انجام عملیات شب را ندارد.');return;}
 const alivePlayers=roomPlayers.filter(p=>p.isAlive!==false);
 const role=myRole||'';
 const addTargetControl=(options,label)=>{
  if(!options.length){addNote(area,'هدف فعالی برای انتخاب وجود ندارد.');return false;}
  area.append(createPlayerSelect('actionTarget',options,label));return true;
 };
 const runAction=label=>addActionButton(area,label,nightAction);
 if(hasNightWeapon){
  addNote(area,'یک اسلحه برای این شب به شما سپرده شده است؛ هدف زنده را انتخاب کن.');
  if(addTargetControl(targets,'هدف شلیک را انتخاب کن'))runAction('شلیک با اسلحه دریافتی');
  return;
 }
 if(['godfather','mafia','recruited_mafia'].includes(role)){
  addNote(area,'عملیات گروه مافیا: هدف حمله شب را انتخاب کن.');
  if(addTargetControl(targets,'هدف حمله مافیا'))runAction('ثبت حمله شب مافیا');return;
 }
 if(role==='doctor'){
  addNote(area,'دکتر می‌تواند یکی از بازیکنان زنده، حتی خودش را نجات دهد.');
  if(addTargetControl(alivePlayers,'بازیکن برای نجات'))runAction('ثبت نجات دکتر');return;
 }
 if(role==='guard'){
  addNote(area,'نگهبان باید از یک بازیکن دیگر محافظت کند.');
  if(addTargetControl(targets,'بازیکن برای محافظت'))runAction('ثبت محافظت نگهبان');return;
 }
 if(role==='detective'){
  addNote(area,'یک بازیکن را برای بررسی هویت انتخاب کن.');
  if(addTargetControl(targets,'بازیکن برای استعلام'))runAction('بررسی کارآگاه');return;
 }
 if(role==='sniper'){
  addNote(area,'تک‌تیرانداز در کل بازی فقط یک بار می‌تواند شلیک کند.');
  if(addTargetControl(targets,'هدف شلیک'))runAction('ثبت شلیک تک‌تیرانداز');return;
 }
 if(role==='journalist'){
  addNote(area,'خبرنگار می‌تواند وضعیت جذب‌شدن یک بازیکن را بررسی کند.');
  if(addTargetControl(targets,'بازیکن برای بررسی'))runAction('بررسی خبرنگار');return;
 }
 if(role==='negotiator'){
  addNote(area,'مذاکره‌کننده پس از حذف یکی از اعضای مافیا می‌تواند شهروند یا زره‌پوش را جذب کند.');
  const ability=document.createElement('select');ability.id='specialAbility';
  const option=document.createElement('option');option.value='recruit';option.textContent='جذب بازیکن';ability.append(option);area.append(ability);
  if(addTargetControl(targets,'بازیکن واجد شرایط جذب'))runAction('ثبت مذاکره و جذب');return;
 }
 if(role==='nato'){
  addNote(area,'ناتو یک بار در بازی می‌تواند نقش یک بازیکن را حدس بزند.');
  if(!addTargetControl(targets,'بازیکن برای حدس نقش'))return;
  const guess=document.createElement('select');guess.id='guessRole';
  const first=document.createElement('option');first.value='';first.textContent='نقش احتمالی را انتخاب کن';guess.append(first);
  Object.entries(ROLE_NAMES).forEach(([key,value])=>{const option=document.createElement('option');option.value=key;option.textContent=value;guess.append(option);});
  area.append(guess);runAction('ثبت حدس ناتو');return;
 }
 if(role==='hostage_taker'){
  addNote(area,'گروگان‌گیر می‌تواند توانایی شبانه خود را روی یک بازیکن زنده اجرا کند.');
  if(addTargetControl(targets,'هدف گروگان‌گیری'))runAction('ثبت گروگان‌گیری');return;
 }
 if(role==='gunner'){
  addNote(area,'تفنگدار می‌تواند یک اسلحه برای بازیکن دیگری ارسال کند؛ دریافت‌کننده در همین شب امکان شلیک دارد.');
  if(addTargetControl(targets,'بازیکن دریافت‌کننده اسلحه'))runAction('ارسال اسلحه');return;
 }
 addNote(area,'نقش شما در این شب عملیات ویژه‌ای ندارد.');
}


/* درخواست صحبت */
 async function requestSpeakFromUI(){
 try{
  const targetId=$('speakTarget')?.value;
  if(!targetId)throw new Error('بازیکن را انتخاب کن.');
  const r=await callSocial('requestSpeak',{targetId});
  say(r.message||'درخواست صحبت ارسال شد.');
  await loadSpeakRequests();
 }catch(e){say(e.message)}
}

async function loadSpeakRequests(){
 try{
  const r=await callSocial('listSpeakRequests');
  const list=$('speakRequestsList');
  if(!list)return;
  list.innerHTML='';
  const requests=r.requests||[];
  if(!requests.length){
   list.textContent='درخواستی وجود ندارد.';
   return;
  }
  for(const q of requests){
   const item=document.createElement('div');
   item.className='player-card';
   const desc=document.createElement('div');
   desc.textContent=q.senderName+' درخواست صحبت از '+q.targetName+' دارد. وضعیت: '+q.status;
   item.append(desc);

   if(q.targetId===userId&&q.status==='pending'){
    const a=document.createElement('button');
    a.className='wide';
    a.textContent='قبول درخواست';
    a.onclick=()=>respondSpeakFromUI(q.id,'accepted');

    const b=document.createElement('button');
    b.className='wide secondary';
    b.textContent='رد درخواست';
    b.onclick=()=>respondSpeakFromUI(q.id,'rejected');

    item.append(a,b);
   }
   list.append(item);
  }
 }catch(e){console.warn('Speak requests:',e)}
}

async function respondSpeakFromUI(id,decision){
 try{
  const r=await callSocial('respondSpeak',{requestId:id,decision});
  if(r.currentSpeakerId)currentSpeakerId=r.currentSpeakerId;
  say(r.message||'پاسخ ثبت شد.');
  await refreshGameState();
 }catch(e){say(e.message)}
}



/* رأی‌گیری */

async function loadPhaseVotes(){
 try{
  const r = await callSocial('listVotes');
  const list = $('phaseVotesList');
  if(!list) return;

  list.innerHTML = '';

  const votes = r.votes || [];
  if(isModerator){
   if(narratorVotePhase!==currentPhase){narratorVotePhase=currentPhase;narratorVoteCount=0;}
   if(votes.length>narratorVoteCount){
    const added=votes.slice(narratorVoteCount);
    narratorVoteCount=votes.length;
    for(const v of added){
     const voter=v.voterName||'یک بازیکن',target=v.targetName||'هدف انتخاب‌شده';
     await publishNarration(voter+' رأی خود را به '+target+' ثبت کرد.');
    }
    await loadNarration();
   }
  }

  if(!votes.length){
   const empty = document.createElement('div');
   empty.className = 'royal-vote-empty';
   empty.textContent = 'هنوز رأیی ثبت نشده است.';
   list.append(empty);
   return;
  }

  const counts = new Map();

  votes.forEach(v => {
   const key = String(v.targetId || v.targetName || 'unknown');
   const old = counts.get(key) || {
    name: v.targetName || 'بازیکن نامشخص',
    count: 0
   };
   old.count++;
   counts.set(key, old);
  });

  const ranking = [...counts.entries()]
   .sort((a,b) => b[1].count - a[1].count);

  const highest = ranking[0]?.[1].count || 0;
  const leaders = ranking.filter(x => x[1].count === highest);

  const summary = document.createElement('div');
  summary.className = 'royal-vote-summary';

  if(leaders.length === 1){
   summary.textContent =
    '♛ پیشتاز رأی‌گیری: ' +
    leaders[0][1].name +
    ' — ' + highest + ' رأی';
  }else{
   summary.textContent =
    '⚖️ رقابت نزدیک؛ ' +
    leaders.map(x => x[1].name).join(' و ') +
    ' با ' + highest + ' رأی';
  }

  list.append(summary);

  const countTitle = document.createElement('div');
  countTitle.className = 'royal-vote-count-title';
  countTitle.textContent = 'تعداد آرای هر بازیکن';
  list.append(countTitle);

  ranking.forEach(([key,data]) => {
   const row = document.createElement('div');
   row.className = 'royal-vote-count-row';

   if(data.count === highest){
    row.classList.add('is-leading');
   }

   const name = document.createElement('span');
   name.textContent = data.name;

   const count = document.createElement('strong');
   count.textContent = data.count + ' رأی';

   row.append(name,count);
   list.append(row);
  });

  const detailTitle = document.createElement('div');
  detailTitle.className = 'royal-vote-count-title';
  detailTitle.textContent = 'جزئیات آرای ثبت‌شده';
  list.append(detailTitle);

  votes.forEach(v => {
   const item = document.createElement('div');
   item.className = 'player-card royal-vote-row';

   item.textContent =
    (v.voterName || 'بازیکن') +
    ' ← ' +
    (v.targetName || 'نامشخص');

   list.append(item);
  });

 }catch(e){
  console.warn('Votes:',e);
 }
}

async function nightAction(){
 try{
  const targetUserId=$('actionTarget')?.value;
  if(!targetUserId)throw new Error('بازیکن موردنظر را انتخاب کن.');
  const data={targetUserId};

  if(myRole==='negotiator'){
   const ability=$('specialAbility')?.value;
   if(ability)data.ability=ability;
  }

  if(myRole==='nato'){
   const guessRole=$('guessRole')?.value;
   if(!guessRole)throw new Error('نقشی را برای حدس انتخاب کن.');
   data.ability='guess';
   data.guessRole=guessRole;
  }
  if(hasNightWeapon && myRole!=='gunner')data.ability='gunner_shoot';

  const r=await callRole('nightAction',data);
  if(myRole==='detective' && typeof r.isMafia==='boolean'){
   const target=roomPlayers.find(p=>p.UserId===targetUserId);
   const targetName=target?.PlayerName||'بازیکن انتخاب‌شده';
   say(targetName+(r.isMafia?' عضو گروه مافیاست.':' عضو گروه مافیا نیست.'));
  }else{
   say(r.message||'اقدام شب ثبت شد.');
  }
  await refreshGameState();
 }catch(e){say(e.message)}
}

async function submitVote(){
 try{
  const targetId=$('actionTarget')?.value;
  if(!targetId)throw new Error('بازیکن موردنظر را انتخاب کن.');
  const r=await callSocial('submitVote',{targetId});
  say(r.message||'رأی ثبت شد.');
  await loadPhaseVotes();
 }catch(e){say(e.message)}
}

async function submitFinalVote(){
 try{
  const r=await callSocial('submitFinalVote');
  say(r.message||'رأی نهایی ثبت شد.');
  await loadPhaseVotes();
 }catch(e){say(e.message)}
}

/* کنترل مدیر */
async function advancePhase(){
 if(advancingPhase||!currentRoom)return;
 advancingPhase=true;
 try{
  const r=await callRole('advancePhase');
  say(r.message||'مرحله تغییر کرد.');
  await refreshGameState();
 }catch(e){say(e.message)}
 finally{advancingPhase=false}
}

async function togglePause(){
 try{
  const r=await callRole('pauseGame');
  isPaused=!!r.isPaused;
  if(isPaused)await disconnectVoice();
  say(r.message||'وضعیت بازی تغییر کرد.');
  await refreshGameState();
 }catch(e){say(e.message)}
}

async function showModeratorRoles(){
 try{
  const r=await callRole('moderatorRoles');
  const roles=r.roles||[];
  if(!roles.length){say('نقشی ثبت نشده است.');return}
  say(roles.map(x=>x.userId+': '+roleLabel(x.role)).join('\n'));
 }catch(e){say(e.message)}
}

/* گفتگو */
async function sendChat(){
 const content=$('chatInput').value.trim();
 if(!content||!currentRoom)return;
 try{
  await db.createRow({
   databaseId:CFG.database,tableId:CFG.messages,rowId:Appwrite.ID.unique(),
   data:{
    roomcode:currentRoom,userId,PlayerName:userName,content,
    phase:currentPhase,messageType:'chat',targetUserId:'',isRead:false
   }
  });
  $('chatInput').value='';
  await loadChat();
 }catch(e){say('ارسال پیام ناموفق بود: '+e.message)}
}

async function loadChat(){
 if(!currentRoom)return;
 try{
  const r=await db.listRows({
   databaseId:CFG.database,tableId:CFG.messages,
   queries:[
    Appwrite.Query.equal('roomcode',currentRoom),
    Appwrite.Query.equal('messageType','chat'),
    Appwrite.Query.limit(100)
   ]
  });

  $('chatBox').innerHTML='';
  for(const m of r.rows){
   const d=document.createElement('div');
   d.className='chat-message';
   const b=document.createElement('b');
   b.textContent=(m.PlayerName||'بازیکن')+' : ';
   const s=document.createElement('span');
   s.textContent=m.content||'';
   d.append(b,s);
   $('chatBox').append(d);
  }
  $('chatBox').scrollTop=$('chatBox').scrollHeight;
 }catch(e){console.warn('Chat error:',e)}
}

/* خروج از اتاق */
async function copyRoomCode(){
 try{
  await navigator.clipboard.writeText(currentRoom);
  say('کد اتاق کپی شد.');
 }catch(e){say('کد اتاق: '+currentRoom)}
}

async function leaveRoom(showMessage=true){
 if(!currentRoom)return true;
 try{
  await disconnectVoice();
  const r=await callSocial('leaveRoom');
  if(!r||r.success!==true)throw new Error(r?.message||'خروج انجام نشد.');
  stopRoomLoops();
  clearRoomState();
  if(showMessage)say(r.message||'از اتاق خارج شدی.');
  await loadPublicRooms();
  return true;
 }catch(e){
  say('خروج ناموفق بود: '+e.message);
  return false;
 }
}

function clearRoomState(){
 currentRoom='';
 currentHost='';
 myPlayerRow='';
 myRole='';
 ready=false;
 isModerator=false;
 roomPlayers=[];
 currentSpeakerId='';
 currentDefenseTargetId='';
 currentPhase='lobby';
 lastPhase='';
 narratorSnapshot=null;
 narratorVotePhase='';narratorVoteCount=0;
 $('game').classList.add('hidden');
 $('entry').classList.remove('hidden');
 $('gamePanel').classList.add('hidden');
 $('myRole').classList.add('hidden');
}

async function logout() {
  const buttons = document.querySelectorAll(
    'button[onclick="logout()"]'
  );

  try {
    buttons.forEach(button => {
      button.disabled = true;
      button.textContent = 'در حال خروج...';
    });

    requireSdk();

    // ابتدا خروج از اتاق فعلی
    if (currentRoom) {
      const left = await leaveRoom(false);

      if (!left) {
        throw new Error(
          'خروج از اتاق انجام نشد. دوباره تلاش کن.'
        );
      }
    }

    // بستن نشست حساب کاربری
    await account.deleteSession({
      sessionId: 'current'
    });

    // پاک کردن اطلاعات حساب از حافظه برنامه
    await disconnectVoice();
    stopRoomLoops();

    clearRoomState();

    userId = '';
    userName = '';
    savedAvatarRef = '';

    // بازگشت به صفحه ورود
    $('app').classList.add('hidden');
    $('welcome').classList.remove('hidden');
    $('welcome').hidden=false;
    $('welcome').style.removeProperty('display');
    $('welcome').removeAttribute('aria-hidden');

    $('password').value = '';

    authSay('با موفقیت از حساب خارج شدی.');

  } catch (error) {
    console.error('Logout error:', error);

    authSay(
      'خروج ناموفق بود: ' +
      (error?.message || 'خطای نامشخص')
    );

  } finally {
    buttons.forEach(button => {
      button.disabled = false;
      button.textContent = 'خروج از حساب';
    });
  }
}

async function resetRoomView(message){
 await disconnectVoice();
 stopRoomLoops();
 clearRoomState();
 say(message||'اتاق بسته شد.');
 await loadPublicRooms();
}
/* ارتباط صوتی LiveKit - Push to Talk */
function voiceStatus(m){
 const el=$('voiceStatus');
 if(el)el.textContent=m;
}

async function disconnectVoice(){
 voiceGeneration++;
 pttHeld=false;
 pttStarting=false;

 const button=$('pttButton');
 if(button){
  button.disabled=true;
  button.textContent='🎙️ برای صحبت نگه دار';
 }

 const oldRoom=voiceRoomClient;
 voiceRoomClient=null;
 voiceCanPublish=false;
 voiceRoomCode='';
 voiceSpeakerId='';

 if(oldRoom){
  try{await oldRoom.localParticipant.setMicrophoneEnabled(false)}catch(e){}
  try{await oldRoom.disconnect()}catch(e){}
 }

 const audio=$('voiceAudio');
 if(audio)audio.innerHTML='';
}

async function ensureVoiceConnection(){
 const allowedPhase=currentPhase==='lobby'||currentPhase==='discussion';

 if(!currentRoom||!allowedPhase||isPaused||!userId){
  if(voiceRoomClient||pttHeld)await disconnectVoice();
  voiceStatus('ارتباط صوتی در این مرحله فعال نیست.');
  return;
 }

 if(!window.LivekitClient){
  voiceStatus('کتابخانه LiveKit بارگذاری نشده است.');
  return;
 }

 const expectedRoom=currentRoom;
 const expectedPhase=currentPhase;
 const expectedSpeaker=currentSpeakerId;
 const shouldPublish=expectedPhase==='lobby'||expectedSpeaker===userId;

 if(voiceRoomClient&&voiceRoomCode===expectedRoom&&
    voiceSpeakerId===expectedSpeaker&&voiceCanPublish===shouldPublish){
  updateVoiceButton();
  return;
 }

 if(voiceConnecting)return;
 voiceConnecting=true;

 try{
  await disconnectVoice();
  const myGeneration=voiceGeneration;
  voiceStatus('در حال اتصال به اتاق صوتی...');

  const result=await callSocial('getVoiceToken');
  if(!result||!result.token||!result.url)
   throw new Error('توکن ارتباط صوتی دریافت نشد.');

  if(myGeneration!==voiceGeneration||currentRoom!==expectedRoom||
     currentPhase!==expectedPhase||isPaused)return;

  const room=new LivekitClient.Room({
   adaptiveStream:true,
   dynacast:true
  });

  room.on(LivekitClient.RoomEvent.TrackSubscribed,track=>{
   if(track.kind!==LivekitClient.Track.Kind.Audio)return;
   const el=track.attach();
   el.autoplay=true;
   el.playsInline=true;
   const container=$('voiceAudio');
   if(container)container.appendChild(el);
   el.play().catch(()=>voiceStatus('برای شنیدن صدا، دکمه فعال‌سازی پخش صدا را بزن.'));
  });

  room.on(LivekitClient.RoomEvent.TrackUnsubscribed,track=>{
   track.detach().forEach(el=>el.remove());
  });

  room.on(LivekitClient.RoomEvent.Disconnected,()=>{
   if(voiceRoomClient===room){
    voiceRoomClient=null;
    voiceCanPublish=false;
    voiceRoomCode='';
    voiceSpeakerId='';
    pttHeld=false;
    updateVoiceButton();
    voiceStatus('ارتباط صوتی قطع شد.');
   }
  });

  await room.connect(result.url,result.token);

  if(myGeneration!==voiceGeneration||currentRoom!==expectedRoom||
     currentPhase!==expectedPhase||isPaused){
   await room.disconnect();
   return;
  }

  voiceRoomClient=room;
  voiceRoomCode=expectedRoom;
  voiceSpeakerId=expectedSpeaker;
  voiceCanPublish=result.canPublish===true;

  await room.localParticipant.setMicrophoneEnabled(false);

  voiceStatus(voiceCanPublish
   ?'متصل شدی؛ برای صحبت دکمه میکروفون را نگه دار.'
   :'متصل شدی؛ صدای بازیکنان را می‌شنوی.');

  updateVoiceButton();

 }catch(e){
  console.error('LiveKit connection error:',e);
  voiceStatus('خطای اتصال صوتی: '+(e.message||'نامشخص'));
 }finally{
  voiceConnecting=false;
 }
}

function updateVoiceButton(){
 const b=$('pttButton');
 if(!b)return;

 const allowed=!!voiceRoomClient&&voiceCanPublish&&
  (currentPhase==='lobby'||
   (currentPhase==='discussion'&&currentSpeakerId===userId))&&!isPaused;

 b.disabled=!allowed;
 b.textContent=!allowed
  ?'🎙️ میکروفون در دسترس نیست'
  :pttHeld
   ?'🔴 در حال ارسال صدا...'
   :'🎙️ برای صحبت نگه دار';
}

async function startPushToTalk(event){
 if(event)event.preventDefault();

 const canSpeak=currentPhase==='lobby'||
  (currentPhase==='discussion'&&currentSpeakerId===userId);

 if(!voiceRoomClient||!voiceCanPublish||!canSpeak||
    isPaused||pttHeld||pttStarting)return;

 pttHeld=true;
 pttStarting=true;
 updateVoiceButton();
 const room=voiceRoomClient;

 try{
  await room.localParticipant.setMicrophoneEnabled(true);

  const stillAllowed=currentPhase==='lobby'||
   (currentPhase==='discussion'&&currentSpeakerId===userId);

  if(!pttHeld||room!==voiceRoomClient||!stillAllowed||isPaused){
   await room.localParticipant.setMicrophoneEnabled(false);
   return;
  }

  voiceStatus('میکروفون روشن است؛ صحبت کن.');
  if(userId)req('recordHubEvent',{type:'speech',title:'مشارکت صوتی',payload:{roomcode:currentRoom||''}}).catch(e=>console.warn('Speech activity:',e.message));
 }catch(e){
  pttHeld=false;
  voiceStatus('فعال‌سازی میکروفون ناموفق بود: '+e.message);
 }finally{
  pttStarting=false;
  updateVoiceButton();
 }
}

async function stopPushToTalk(event){
 if(event)event.preventDefault();
 if(!pttHeld&&!pttStarting)return;

 pttHeld=false;
 updateVoiceButton();
 const room=voiceRoomClient;

 if(room){
  try{
   await room.localParticipant.setMicrophoneEnabled(false);
   voiceStatus('میکروفون خاموش شد.');
  }catch(e){
   voiceStatus('قطع میکروفون ناموفق بود.');
  }
 }
}

function setupVoiceControls(){
 const b=$('pttButton');
 const audioButton=$('enableAudioButton');

 if(b&&!b.dataset.voiceReady){
  b.dataset.voiceReady='1';

  b.addEventListener('pointerdown',event=>{
   try{b.setPointerCapture(event.pointerId)}catch(e){}
   startPushToTalk(event);
  });

  b.addEventListener('pointerup',stopPushToTalk);
  b.addEventListener('pointercancel',stopPushToTalk);
  b.addEventListener('pointerleave',stopPushToTalk);
  b.addEventListener('lostpointercapture',stopPushToTalk);
  b.addEventListener('contextmenu',event=>event.preventDefault());
 }

 if(audioButton&&!audioButton.dataset.voiceReady){
  audioButton.dataset.voiceReady='1';
  audioButton.addEventListener('click',async()=>{
   try{
    if(!voiceRoomClient)await ensureVoiceConnection();
    if(voiceRoomClient){
     await voiceRoomClient.startAudio();
     voiceStatus('پخش صدای بازیکنان فعال شد.');
    }
   }catch(e){
    voiceStatus('فعال‌سازی پخش صدا ناموفق بود: '+e.message);
   }
  });
 }
}

/* راه‌اندازی */
$('chatInput').addEventListener('keydown',e=>{
 if(e.key==='Enter')sendChat();
});

window.addEventListener('error',e=>
 console.error('JavaScript error:',e.message,e.filename,e.lineno)
);

window.addEventListener('unhandledrejection',e=>
 console.error('Unhandled promise:',e.reason)
);


// قطع فوری میکروفون هنگام خروج از صفحه یا از دست رفتن فوکوس
document.addEventListener('visibilitychange', () => {
  if (document.hidden && (pttHeld || pttStarting)) {
    stopPushToTalk();
  }
});

window.addEventListener('blur', () => {
  if (pttHeld || pttStarting) {
    stopPushToTalk();
  }
});

window.addEventListener('pagehide', () => {
  if (pttHeld || pttStarting) {
    stopPushToTalk();
  }
});


setupVoiceControls();

// همیشه ورود به برنامه از صفحه ثبت‌نام آغاز می‌شود؛
// نشست قبلی نباید بدون اقدام کاربر، صفحه بازی را باز کند.
(function(){
 $('welcome')?.classList.remove('hidden');
  if($('welcome')){$('welcome').hidden=false;$('welcome').style.removeProperty('display');$('welcome').removeAttribute('aria-hidden');}
 $('app')?.classList.add('hidden');
 $('registerMode')?.classList.remove('hidden');
 $('emailMode')?.classList.add('hidden');
 $('mainMenu')?.classList.remove('hidden');
 $('entry')?.classList.add('hidden');
 $('game')?.classList.add('hidden');
 if(sdkError){
  authSay('خطای راه‌اندازی Appwrite: '+sdkError);
 }else{
  authSay('');
 }
})();
