# MAFIA MAN — Native Android

این پوشه اپ بومی Flutter است؛ WebView و بارگذاری سایت در آن استفاده نمی‌شود.

## وضعیت فعلی
- پوسته اولیه Flutter و صفحه ورود فارسی RTL
- تم مشکی و طلایی
- هنوز به Appwrite یا LiveKit متصل نشده است؛ دکمه‌ها عمداً فقط پیام وضعیت نمایش می‌دهند.
- هیچ تغییری در نسخه وب یا سرویس‌های فعال ایجاد نشده است.

## شناسه برنامه
- Android application ID: `com.mafiaman.game`

## ساخت محلی
پس از نصب Flutter و Android SDK:
```bash
cd mobile
flutter create . --org com.mafiaman --project-name game --platforms android
flutter pub get
flutter build apk --debug
```

برای نسخه انتشار، امضای APK باید با کلید امن خارج از مخزن تنظیم شود.


Latest build pipeline includes the Appwrite-backed native sign-in flow and Android platform registration.

Build validation refresh.
