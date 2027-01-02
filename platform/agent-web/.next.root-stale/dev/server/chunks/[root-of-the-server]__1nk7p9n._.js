module.exports = [
"[externals]/crypto [external] (crypto, cjs)", ((__turbopack_context__, module, exports) => {

var mod = __turbopack_context__.x("crypto", () => require("crypto"));

module.exports = mod;
}),
"[externals]/next/dist/compiled/@opentelemetry/api [external] (next/dist/compiled/@opentelemetry/api, cjs)", ((__turbopack_context__, module, exports) => {

var mod = __turbopack_context__.x("next/dist/compiled/@opentelemetry/api", () => require("next/dist/compiled/@opentelemetry/api"));

module.exports = mod;
}),
"[externals]/next/dist/compiled/next-server/app-page-turbo.runtime.dev.js [external] (next/dist/compiled/next-server/app-page-turbo.runtime.dev.js, cjs)", ((__turbopack_context__, module, exports) => {

var mod = __turbopack_context__.x("next/dist/compiled/next-server/app-page-turbo.runtime.dev.js", () => require("next/dist/compiled/next-server/app-page-turbo.runtime.dev.js"));

module.exports = mod;
}),
"[externals]/next/dist/compiled/next-server/app-route-turbo.runtime.dev.js [external] (next/dist/compiled/next-server/app-route-turbo.runtime.dev.js, cjs)", ((__turbopack_context__, module, exports) => {

var mod = __turbopack_context__.x("next/dist/compiled/next-server/app-route-turbo.runtime.dev.js", () => require("next/dist/compiled/next-server/app-route-turbo.runtime.dev.js"));

module.exports = mod;
}),
"[externals]/next/dist/server/app-render/action-async-storage.external.js [external] (next/dist/server/app-render/action-async-storage.external.js, cjs)", ((__turbopack_context__, module, exports) => {

var mod = __turbopack_context__.x("next/dist/server/app-render/action-async-storage.external.js", () => require("next/dist/server/app-render/action-async-storage.external.js"));

module.exports = mod;
}),
"[externals]/next/dist/server/app-render/after-task-async-storage.external.js [external] (next/dist/server/app-render/after-task-async-storage.external.js, cjs)", ((__turbopack_context__, module, exports) => {

var mod = __turbopack_context__.x("next/dist/server/app-render/after-task-async-storage.external.js", () => require("next/dist/server/app-render/after-task-async-storage.external.js"));

module.exports = mod;
}),
"[externals]/next/dist/server/app-render/work-async-storage.external.js [external] (next/dist/server/app-render/work-async-storage.external.js, cjs)", ((__turbopack_context__, module, exports) => {

var mod = __turbopack_context__.x("next/dist/server/app-render/work-async-storage.external.js", () => require("next/dist/server/app-render/work-async-storage.external.js"));

module.exports = mod;
}),
"[externals]/next/dist/server/app-render/work-unit-async-storage.external.js [external] (next/dist/server/app-render/work-unit-async-storage.external.js, cjs)", ((__turbopack_context__, module, exports) => {

var mod = __turbopack_context__.x("next/dist/server/app-render/work-unit-async-storage.external.js", () => require("next/dist/server/app-render/work-unit-async-storage.external.js"));

module.exports = mod;
}),
"[externals]/next/dist/server/runtime-reacts.external.js [external] (next/dist/server/runtime-reacts.external.js, cjs)", ((__turbopack_context__, module, exports) => {

var mod = __turbopack_context__.x("next/dist/server/runtime-reacts.external.js", () => require("next/dist/server/runtime-reacts.external.js"));

module.exports = mod;
}),
"[externals]/next/dist/shared/lib/no-fallback-error.external.js [external] (next/dist/shared/lib/no-fallback-error.external.js, cjs)", ((__turbopack_context__, module, exports) => {

var mod = __turbopack_context__.x("next/dist/shared/lib/no-fallback-error.external.js", () => require("next/dist/shared/lib/no-fallback-error.external.js"));

module.exports = mod;
}),
"[externals]/node:stream [external] (node:stream, cjs)", ((__turbopack_context__, module, exports) => {

var mod = __turbopack_context__.x("node:stream", () => require("node:stream"));

module.exports = mod;
}),
"[project]/src/app/api/admin/login/route.ts [app-route] (ecmascript)", ((__turbopack_context__) => {
"use strict";

__turbopack_context__.s([
    "POST",
    ()=>POST
]);
var __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$server$2e$js__$5b$app$2d$route$5d$__$28$ecmascript$29$__ = __turbopack_context__.i("[project]/node_modules/next/server.js [app-route] (ecmascript)");
var __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$password$2d$auth$2e$ts__$5b$app$2d$route$5d$__$28$ecmascript$29$__ = __turbopack_context__.i("[project]/src/lib/password-auth.ts [app-route] (ecmascript)");
;
;
async function POST(request) {
    try {
        if (!(0, __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$password$2d$auth$2e$ts__$5b$app$2d$route$5d$__$28$ecmascript$29$__["isPasswordAuthConfigured"])()) {
            return __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$server$2e$js__$5b$app$2d$route$5d$__$28$ecmascript$29$__["NextResponse"].json({
                error: "Вход по паролю не настроен"
            }, {
                status: 503
            });
        }
        let body;
        try {
            body = await request.json();
        } catch  {
            return __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$server$2e$js__$5b$app$2d$route$5d$__$28$ecmascript$29$__["NextResponse"].json({
                error: "Некорректный JSON"
            }, {
                status: 400
            });
        }
        const record = body && typeof body === "object" ? body : {};
        const email = typeof record.email === "string" ? record.email : "";
        const password = typeof record.password === "string" ? record.password : "";
        if (!email || !password) {
            return __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$server$2e$js__$5b$app$2d$route$5d$__$28$ecmascript$29$__["NextResponse"].json({
                error: "Укажите email и пароль"
            }, {
                status: 400
            });
        }
        if (!(0, __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$password$2d$auth$2e$ts__$5b$app$2d$route$5d$__$28$ecmascript$29$__["verifyAdminPassword"])(email, password)) {
            return __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$server$2e$js__$5b$app$2d$route$5d$__$28$ecmascript$29$__["NextResponse"].json({
                error: "Неверный email или пароль"
            }, {
                status: 401
            });
        }
        const token = (0, __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$password$2d$auth$2e$ts__$5b$app$2d$route$5d$__$28$ecmascript$29$__["createPasswordSessionToken"])(email);
        if (!token) {
            return __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$server$2e$js__$5b$app$2d$route$5d$__$28$ecmascript$29$__["NextResponse"].json({
                error: "Не настроен секрет сессии (JWT_SECRET)"
            }, {
                status: 503
            });
        }
        const response = __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$server$2e$js__$5b$app$2d$route$5d$__$28$ecmascript$29$__["NextResponse"].json({
            ok: true
        });
        response.cookies.set(__TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$password$2d$auth$2e$ts__$5b$app$2d$route$5d$__$28$ecmascript$29$__["AGENT_ADMIN_COOKIE"], token, (0, __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$password$2d$auth$2e$ts__$5b$app$2d$route$5d$__$28$ecmascript$29$__["adminSessionCookieOptions"])());
        return response;
    } catch (error) {
        console.error("[agent-web/api/admin/login]", error);
        return __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$server$2e$js__$5b$app$2d$route$5d$__$28$ecmascript$29$__["NextResponse"].json({
            error: "Не удалось войти"
        }, {
            status: 500
        });
    }
}
}),
"[project]/src/lib/password-auth.ts [app-route] (ecmascript)", ((__turbopack_context__) => {
"use strict";

__turbopack_context__.s([
    "AGENT_ADMIN_COOKIE",
    ()=>AGENT_ADMIN_COOKIE,
    "adminSessionCookieOptions",
    ()=>adminSessionCookieOptions,
    "createPasswordSessionToken",
    ()=>createPasswordSessionToken,
    "createTelegramSessionToken",
    ()=>createTelegramSessionToken,
    "getConfiguredAdminEmail",
    ()=>getConfiguredAdminEmail,
    "getConfiguredAdminPassword",
    ()=>getConfiguredAdminPassword,
    "getCookieValue",
    ()=>getCookieValue,
    "isPasswordAuthConfigured",
    ()=>isPasswordAuthConfigured,
    "sessionSecretConfigured",
    ()=>sessionSecretConfigured,
    "verifyAdminPassword",
    ()=>verifyAdminPassword,
    "verifyPasswordSessionToken",
    ()=>verifyPasswordSessionToken
]);
var __TURBOPACK__imported__module__$5b$externals$5d2f$crypto__$5b$external$5d$__$28$crypto$2c$__cjs$29$__ = __turbopack_context__.i("[externals]/crypto [external] (crypto, cjs)");
;
const AGENT_ADMIN_COOKIE = "agent_admin_session";
const SESSION_TTL_SEC = 60 * 60 * 24 * 7; // 7 days
const TELEGRAM_SESSION_EMAIL = "telegram-admin@local";
function normalizeEmail(value) {
    return value.trim().toLowerCase();
}
function getConfiguredAdminEmail() {
    return normalizeEmail(process.env.AGENT_ADMIN_EMAIL?.trim() || process.env.CRM_ADMIN_EMAIL || "");
}
function getConfiguredAdminPassword() {
    return process.env.AGENT_ADMIN_PASSWORD || process.env.CRM_ADMIN_PASSWORD || "";
}
function isPasswordAuthConfigured() {
    return Boolean(getConfiguredAdminEmail() && getConfiguredAdminPassword());
}
function sessionSecret() {
    const secret = process.env.AGENT_ADMIN_SESSION_SECRET?.trim() || process.env.CRM_ADMIN_SESSION_SECRET?.trim() || process.env.JWT_SECRET?.trim() || process.env.AGENT_API_KEY?.trim() || "";
    return secret.length >= 16 ? secret : null;
}
function sessionSecretConfigured() {
    return Boolean(sessionSecret());
}
function timingSafeEqualString(a, b) {
    const aBuf = Buffer.from(a);
    const bBuf = Buffer.from(b);
    if (aBuf.length !== bBuf.length) return false;
    return __TURBOPACK__imported__module__$5b$externals$5d2f$crypto__$5b$external$5d$__$28$crypto$2c$__cjs$29$__["default"].timingSafeEqual(aBuf, bBuf);
}
function verifyAdminPassword(email, password) {
    if (!isPasswordAuthConfigured()) return false;
    const expectedEmail = getConfiguredAdminEmail();
    const expectedPassword = getConfiguredAdminPassword();
    const emailOk = timingSafeEqualString(normalizeEmail(email), expectedEmail);
    const passwordOk = timingSafeEqualString(password, expectedPassword);
    return emailOk && passwordOk;
}
function b64url(input) {
    return Buffer.from(input).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function fromB64url(input) {
    const padded = input.replace(/-/g, "+").replace(/_/g, "/");
    const pad = padded.length % 4 === 0 ? "" : "=".repeat(4 - padded.length % 4);
    return Buffer.from(padded + pad, "base64");
}
function signPayload(payloadB64, secret) {
    return b64url(__TURBOPACK__imported__module__$5b$externals$5d2f$crypto__$5b$external$5d$__$28$crypto$2c$__cjs$29$__["default"].createHmac("sha256", secret).update(payloadB64).digest());
}
function createPasswordSessionToken(email, nowMs = Date.now()) {
    const secret = sessionSecret();
    if (!secret) return null;
    const payload = {
        email: normalizeEmail(email),
        exp: Math.floor(nowMs / 1000) + SESSION_TTL_SEC,
        via: "password"
    };
    const payloadB64 = b64url(JSON.stringify(payload));
    const sig = signPayload(payloadB64, secret);
    return `${payloadB64}.${sig}`;
}
function createTelegramSessionToken(nowMs = Date.now()) {
    const secret = sessionSecret();
    if (!secret) return null;
    const email = getConfiguredAdminEmail() || TELEGRAM_SESSION_EMAIL;
    const payload = {
        email: normalizeEmail(email),
        exp: Math.floor(nowMs / 1000) + SESSION_TTL_SEC,
        via: "telegram"
    };
    const payloadB64 = b64url(JSON.stringify(payload));
    const sig = signPayload(payloadB64, secret);
    return `${payloadB64}.${sig}`;
}
function verifyPasswordSessionToken(token, nowMs = Date.now()) {
    if (!token) return null;
    const secret = sessionSecret();
    if (!secret) return null;
    const [payloadB64, sig] = token.split(".");
    if (!payloadB64 || !sig) return null;
    const expected = signPayload(payloadB64, secret);
    if (!timingSafeEqualString(sig, expected)) return null;
    try {
        const raw = JSON.parse(fromB64url(payloadB64).toString("utf8"));
        if (!raw?.email || typeof raw.exp !== "number") return null;
        if (raw.exp * 1000 <= nowMs) return null;
        if (raw.via === "telegram") {
            return {
                email: normalizeEmail(raw.email),
                exp: raw.exp,
                via: "telegram"
            };
        }
        if (normalizeEmail(raw.email) !== getConfiguredAdminEmail()) return null;
        return {
            email: normalizeEmail(raw.email),
            exp: raw.exp,
            via: "password"
        };
    } catch  {
        return null;
    }
}
function getCookieValue(cookieHeader, name) {
    if (!cookieHeader) return "";
    const parts = cookieHeader.split(";");
    for (const part of parts){
        const [rawName, ...rest] = part.trim().split("=");
        if (rawName === name) {
            const raw = rest.join("=");
            try {
                return decodeURIComponent(raw);
            } catch  {
                return raw;
            }
        }
    }
    return "";
}
function adminSessionCookieOptions(maxAge = SESSION_TTL_SEC) {
    const secure = ("TURBOPACK compile-time value", "development") === "production";
    return {
        httpOnly: true,
        // Telegram WebView often needs SameSite=None + Secure in production.
        sameSite: ("TURBOPACK compile-time falsy", 0) ? "TURBOPACK unreachable" : "lax",
        secure,
        path: "/",
        maxAge
    };
}
}),
];

//# sourceMappingURL=%5Broot-of-the-server%5D__1nk7p9n._.js.map