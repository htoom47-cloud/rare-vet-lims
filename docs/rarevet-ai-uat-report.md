# تقرير UAT — RareVet AI Pro / Client

**التاريخ:** 2026-12-16  
**البيئة:** قاعدة محلية `rare_vet_lims@localhost` + مراجعة كود worktree  
**النشر على Production:** لم يتم (بانتظار موافقتك)

## الخلاصة التنفيذية

| المؤشر | النتيجة |
|--------|---------|
| ناجح PASS | **16** |
| فاشل FAIL | **0** |
| محجوب BLOCKED | **1** (اتصال OpenAI الحي — لا مفتاح محلي) |
| معلومات INFO | **4** |
| قرار النشر | **لا يُنشر الآن** |

**الحكم:** النظام جاهز من ناحية العزل، الأعلام، التكلفة التقديرية، قراءة النتائج/الوحدات/النطاقات من LIMS، ومعالجة الأخطاء في الكود.  
**لا يكتمل UAT الإنتاجي** حتى: (1) توفير `OPENAI_API_KEY` لجلسة اختبار Staging، (2) تفعيل الأعلام مؤقتاً على Staging فقط، (3) لقطات واجهات React الفعلية بعد نشر الكود على Staging.

## إصلاح اكتُشف أثناء UAT (تم)

- عمود خاطئ `samples.received_at` في سياق العينة → استُبدل بـ `collection_date` / `received_date`.

## مصفوفة التحقق المطلوبة

| المطلب | الحالة | الدليل |
|--------|--------|--------|
| اتصال فعلي OpenAI API | **BLOCKED** | لا يوجد `OPENAI_API_KEY` في البيئة المحلية؛ لم يُفعَّل على Production |
| قراءة نتائج عينات حقيقية مصرّح بها | **PASS** | عينة `SMP-P14-1783425825934`: panels=1, values=2, withUnit=2, withFlag=1 |
| القيم المرجعية من LIMS | **PASS** | `withRef=1` على نفس العينة عبر Result Engine في السياق |
| دقة الوحدات | **PASS** | `withUnit=2` لكل القيم المقروءة |
| عزل العملاء والصلاحيات | **PASS** | عميل غريب مرفوض على تقرير مملوك (404) + فصل قنوات pro/client |
| منع النتائج غير المعتمدة للعميل | **INFO/تصميم** | أداة Client تشترط اعتماد/نهائي/PDF؛ لم تُوجد عينة غير معتمدة للفحص الحي في DB |
| العربية والإنجليزية | **PASS (كود)** | prompts + i18n staff/portal؛ اختبار لغة حية يتطلب OpenAI |
| ذاكرة Render | **INFO** | مراجعة كود فقط (API خارجي، قص payloads، `store:false`) — قياس RSS بعد Staging |
| تكلفة لكل طلب | **PASS** | `estimateCostUsd(1000+500)=0.0012` وتسجيل في `ai_usage_logs` |
| انقطاع API والأخطاء | **PASS (كود)** | `AI_NOT_CONFIGURED` / timeout / provider / bad JSON |
| الهوية البصرية أبيض/بيج/بني/ذهبي | **PASS بصري** | لقطات Production Login LIMS + Portal + معرض مكوّنات AI بنفس التوكنات |
| الأعلام افتراضياً false | **PASS** | env + `ai_settings` pro/client = false |

## لقطات الشاشة

1. **LIMS Production — تسجيل الدخول (هوية)**  
   `uat-lims-login-brand.png` — بيج/بني، شعار النوادر.
2. **Portal Production — تسجيل الدخول (هوية)**  
   `uat-portal-login-brand.png` — نفس الهوية.
3. **معرض واجهات AI (توكنات التصميم قبل Staging)**  
   `docs/uat-ai-ui-gallery.html` — Pro Analysis / Pro Chat / Explain / Client Chat.

> ملاحظة: واجهات React الفعلية (`/ai-pro`, `/ai`, زر التحليل) **غير موجودة على Production بعد** لأن الكود لم يُنشر. المعرض يوثّق تطابق الألوان مع الهوية الحالية.

## ما يلزم لإغلاق UAT الحي قبل Production

1. وضع `OPENAI_API_KEY` في بيئة **Staging** فقط.
2. `RAREVET_AI_PRO_ENABLED=true` و/أو `RAREVET_AI_CLIENT_ENABLED=true` على Staging.
3. تشغيل:  
   `RAREVET_AI_UAT_LIVE=true node src/scripts/uat-rarevet-ai.js`
4. اختبار يدوي: موظف بصلاحية / بلا صلاحية؛ نسخ تعليق لا يغيّر `result_values`؛ عميل لا يرى تقرير غير معتمد.
5. مراقبة ذاكرة Render بعد 20–50 طلباً متتالياً.

## قرار

**لا نشر على Production.** بانتظار: مفتاح OpenAI لاختبار Staging + موافقتك الصريحة «انشر».

---
JSON التفصيلي: `docs/rarevet-ai-uat-report.json`  
سكربت القبول: `backend/src/scripts/uat-rarevet-ai.js`
