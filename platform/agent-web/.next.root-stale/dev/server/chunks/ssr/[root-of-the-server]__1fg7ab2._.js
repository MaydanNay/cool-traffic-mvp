module.exports = [
"[externals]/crypto [external] (crypto, cjs)", ((__turbopack_context__, module, exports) => {

var mod = __turbopack_context__.x("crypto", () => require("crypto"));

module.exports = mod;
}),
"[externals]/next/dist/shared/lib/no-fallback-error.external.js [external] (next/dist/shared/lib/no-fallback-error.external.js, cjs)", ((__turbopack_context__, module, exports) => {

var mod = __turbopack_context__.x("next/dist/shared/lib/no-fallback-error.external.js", () => require("next/dist/shared/lib/no-fallback-error.external.js"));

module.exports = mod;
}),
"[project]/src/app/favicon.ico (static in ecmascript, tag client)", ((__turbopack_context__) => {

__turbopack_context__.v("/_next/static/media/favicon.2vob68tjqpejf.ico" + (globalThis["NEXT_CLIENT_ASSET_SUFFIX"] || ''));}),
"[project]/src/app/favicon.ico.mjs { IMAGE => \"[project]/src/app/favicon.ico (static in ecmascript, tag client)\" } [app-rsc] (structured image object, ecmascript)", ((__turbopack_context__) => {
"use strict";

__turbopack_context__.s([
    "default",
    ()=>__TURBOPACK__default__export__
]);
var __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$app$2f$favicon$2e$ico__$28$static__in__ecmascript$2c$__tag__client$29$__ = __turbopack_context__.i("[project]/src/app/favicon.ico (static in ecmascript, tag client)");
;
const __TURBOPACK__default__export__ = {
    src: __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$app$2f$favicon$2e$ico__$28$static__in__ecmascript$2c$__tag__client$29$__["default"],
    width: 256,
    height: 256
};
}),
"[project]/src/app/leads/[id]/page.tsx [app-rsc] (ecmascript)", ((__turbopack_context__) => {
"use strict";

__turbopack_context__.s([
    "default",
    ()=>LeadDetailPage
]);
var __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$server$2f$route$2d$modules$2f$app$2d$page$2f$vendored$2f$rsc$2f$react$2d$jsx$2d$dev$2d$runtime$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__ = __turbopack_context__.i("[project]/node_modules/next/dist/server/route-modules/app-page/vendored/rsc/react-jsx-dev-runtime.js [app-rsc] (ecmascript)");
var __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$headers$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__ = __turbopack_context__.i("[project]/node_modules/next/headers.js [app-rsc] (ecmascript)");
var __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$api$2f$navigation$2e$react$2d$server$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__$3c$locals$3e$__ = __turbopack_context__.i("[project]/node_modules/next/dist/api/navigation.react-server.js [app-rsc] (ecmascript) <locals>");
var __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$client$2f$components$2f$navigation$2e$react$2d$server$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__ = __turbopack_context__.i("[project]/node_modules/next/dist/client/components/navigation.react-server.js [app-rsc] (ecmascript)");
var __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$components$2f$AdminLeadDetail$2e$tsx__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__ = __turbopack_context__.i("[project]/src/components/AdminLeadDetail.tsx [app-rsc] (ecmascript)");
var __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$components$2f$AdminLogoutButton$2e$tsx__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__ = __turbopack_context__.i("[project]/src/components/AdminLogoutButton.tsx [app-rsc] (ecmascript)");
var __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$admin$2d$auth$2e$ts__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__$3c$locals$3e$__ = __turbopack_context__.i("[project]/src/lib/admin-auth.ts [app-rsc] (ecmascript) <locals>");
var __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$password$2d$auth$2e$ts__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__ = __turbopack_context__.i("[project]/src/lib/password-auth.ts [app-rsc] (ecmascript)");
;
;
;
;
;
;
;
async function LeadDetailPage() {
    if (!(0, __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$admin$2d$auth$2e$ts__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__$3c$locals$3e$__["isAnyAdminAuthConfigured"])()) {
        return /*#__PURE__*/ (0, __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$server$2f$route$2d$modules$2f$app$2d$page$2f$vendored$2f$rsc$2f$react$2d$jsx$2d$dev$2d$runtime$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["jsxDEV"])("div", {
            className: "flex min-h-full flex-1 items-center justify-center px-4 py-10",
            children: /*#__PURE__*/ (0, __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$server$2f$route$2d$modules$2f$app$2d$page$2f$vendored$2f$rsc$2f$react$2d$jsx$2d$dev$2d$runtime$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["jsxDEV"])("p", {
                className: "max-w-md text-center text-sm text-[var(--tg-hint)]",
                children: "Вход не настроен: задайте AGENT_ADMIN_EMAIL / AGENT_ADMIN_PASSWORD или Telegram allowlist в .env"
            }, void 0, false, {
                fileName: "[project]/src/app/leads/[id]/page.tsx",
                lineNumber: 15,
                columnNumber: 9
            }, this)
        }, void 0, false, {
            fileName: "[project]/src/app/leads/[id]/page.tsx",
            lineNumber: 14,
            columnNumber: 7
        }, this);
    }
    const cookieStore = await (0, __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$headers$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["cookies"])();
    const session = (0, __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$password$2d$auth$2e$ts__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["verifyPasswordSessionToken"])(cookieStore.get(__TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$password$2d$auth$2e$ts__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["AGENT_ADMIN_COOKIE"])?.value);
    if (!session) {
        (0, __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$client$2f$components$2f$navigation$2e$react$2d$server$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["redirect"])("/login");
    }
    return /*#__PURE__*/ (0, __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$server$2f$route$2d$modules$2f$app$2d$page$2f$vendored$2f$rsc$2f$react$2d$jsx$2d$dev$2d$runtime$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["jsxDEV"])("div", {
        className: "flex h-full min-h-0 flex-1 flex-col overflow-hidden",
        children: [
            /*#__PURE__*/ (0, __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$server$2f$route$2d$modules$2f$app$2d$page$2f$vendored$2f$rsc$2f$react$2d$jsx$2d$dev$2d$runtime$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["jsxDEV"])("header", {
                className: "grid shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-b border-[var(--tg-border)] bg-[var(--tg-surface)] px-3 py-2.5 sm:px-4",
                children: [
                    /*#__PURE__*/ (0, __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$server$2f$route$2d$modules$2f$app$2d$page$2f$vendored$2f$rsc$2f$react$2d$jsx$2d$dev$2d$runtime$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["jsxDEV"])("p", {
                        className: "min-w-0 justify-self-start truncate text-sm font-semibold tracking-tight text-[var(--tg-text)]",
                        children: "AI Pro School"
                    }, void 0, false, {
                        fileName: "[project]/src/app/leads/[id]/page.tsx",
                        lineNumber: 32,
                        columnNumber: 9
                    }, this),
                    /*#__PURE__*/ (0, __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$server$2f$route$2d$modules$2f$app$2d$page$2f$vendored$2f$rsc$2f$react$2d$jsx$2d$dev$2d$runtime$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["jsxDEV"])("p", {
                        className: "justify-self-center text-xs font-medium text-[var(--tg-hint)] sm:text-sm",
                        children: "CRM"
                    }, void 0, false, {
                        fileName: "[project]/src/app/leads/[id]/page.tsx",
                        lineNumber: 35,
                        columnNumber: 9
                    }, this),
                    /*#__PURE__*/ (0, __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$server$2f$route$2d$modules$2f$app$2d$page$2f$vendored$2f$rsc$2f$react$2d$jsx$2d$dev$2d$runtime$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["jsxDEV"])("div", {
                        className: "justify-self-end",
                        children: /*#__PURE__*/ (0, __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$server$2f$route$2d$modules$2f$app$2d$page$2f$vendored$2f$rsc$2f$react$2d$jsx$2d$dev$2d$runtime$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["jsxDEV"])(__TURBOPACK__imported__module__$5b$project$5d2f$src$2f$components$2f$AdminLogoutButton$2e$tsx__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["default"], {}, void 0, false, {
                            fileName: "[project]/src/app/leads/[id]/page.tsx",
                            lineNumber: 39,
                            columnNumber: 11
                        }, this)
                    }, void 0, false, {
                        fileName: "[project]/src/app/leads/[id]/page.tsx",
                        lineNumber: 38,
                        columnNumber: 9
                    }, this)
                ]
            }, void 0, true, {
                fileName: "[project]/src/app/leads/[id]/page.tsx",
                lineNumber: 31,
                columnNumber: 7
            }, this),
            /*#__PURE__*/ (0, __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$server$2f$route$2d$modules$2f$app$2d$page$2f$vendored$2f$rsc$2f$react$2d$jsx$2d$dev$2d$runtime$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["jsxDEV"])("main", {
                className: "flex min-h-0 flex-1 overflow-hidden",
                children: /*#__PURE__*/ (0, __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$server$2f$route$2d$modules$2f$app$2d$page$2f$vendored$2f$rsc$2f$react$2d$jsx$2d$dev$2d$runtime$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["jsxDEV"])(__TURBOPACK__imported__module__$5b$project$5d2f$src$2f$components$2f$AdminLeadDetail$2e$tsx__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["default"], {}, void 0, false, {
                    fileName: "[project]/src/app/leads/[id]/page.tsx",
                    lineNumber: 43,
                    columnNumber: 9
                }, this)
            }, void 0, false, {
                fileName: "[project]/src/app/leads/[id]/page.tsx",
                lineNumber: 42,
                columnNumber: 7
            }, this)
        ]
    }, void 0, true, {
        fileName: "[project]/src/app/leads/[id]/page.tsx",
        lineNumber: 30,
        columnNumber: 5
    }, this);
}
}),
"[project]/src/app/leads/[id]/page.tsx [app-rsc] (ecmascript, Next.js Server Component)", (function(__turbopack_context__){

__turbopack_context__.n(__turbopack_context__.i("[project]/src/app/leads/[id]/page.tsx [app-rsc] (ecmascript)"));
}),
"[project]/src/components/AdminLeadDetail.tsx [app-rsc] (client reference proxy)", ((__turbopack_context__) => {
"use strict";

__turbopack_context__.s([
    "default",
    ()=>__TURBOPACK__default__export__
]);
// This file is generated by next-core EcmascriptClientReferenceModule.
var __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$server$2f$route$2d$modules$2f$app$2d$page$2f$vendored$2f$rsc$2f$react$2d$server$2d$dom$2d$turbopack$2d$server$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__ = __turbopack_context__.i("[project]/node_modules/next/dist/server/route-modules/app-page/vendored/rsc/react-server-dom-turbopack-server.js [app-rsc] (ecmascript)");
;
const __TURBOPACK__default__export__ = (0, __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$server$2f$route$2d$modules$2f$app$2d$page$2f$vendored$2f$rsc$2f$react$2d$server$2d$dom$2d$turbopack$2d$server$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["registerClientReference"])(function() {
    throw new Error("Attempted to call the default export of [project]/src/components/AdminLeadDetail.tsx from the server, but it's on the client. It's not possible to invoke a client function from the server, it can only be rendered as a Component or passed to props of a Client Component.");
}, "[project]/src/components/AdminLeadDetail.tsx", "default");
}),
"[project]/src/components/AdminLeadDetail.tsx [app-rsc] (client reference proxy) <module evaluation>", ((__turbopack_context__) => {
"use strict";

__turbopack_context__.s([
    "default",
    ()=>__TURBOPACK__default__export__
]);
// This file is generated by next-core EcmascriptClientReferenceModule.
var __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$server$2f$route$2d$modules$2f$app$2d$page$2f$vendored$2f$rsc$2f$react$2d$server$2d$dom$2d$turbopack$2d$server$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__ = __turbopack_context__.i("[project]/node_modules/next/dist/server/route-modules/app-page/vendored/rsc/react-server-dom-turbopack-server.js [app-rsc] (ecmascript)");
;
const __TURBOPACK__default__export__ = (0, __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$server$2f$route$2d$modules$2f$app$2d$page$2f$vendored$2f$rsc$2f$react$2d$server$2d$dom$2d$turbopack$2d$server$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["registerClientReference"])(function() {
    throw new Error("Attempted to call the default export of [project]/src/components/AdminLeadDetail.tsx <module evaluation> from the server, but it's on the client. It's not possible to invoke a client function from the server, it can only be rendered as a Component or passed to props of a Client Component.");
}, "[project]/src/components/AdminLeadDetail.tsx <module evaluation>", "default");
}),
"[project]/src/components/AdminLeadDetail.tsx [app-rsc] (ecmascript)", ((__turbopack_context__) => {
"use strict";

var __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$components$2f$AdminLeadDetail$2e$tsx__$5b$app$2d$rsc$5d$__$28$client__reference__proxy$29$__$3c$module__evaluation$3e$__ = __turbopack_context__.i("[project]/src/components/AdminLeadDetail.tsx [app-rsc] (client reference proxy) <module evaluation>");
var __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$components$2f$AdminLeadDetail$2e$tsx__$5b$app$2d$rsc$5d$__$28$client__reference__proxy$29$__ = __turbopack_context__.i("[project]/src/components/AdminLeadDetail.tsx [app-rsc] (client reference proxy)");
;
__turbopack_context__.n(__TURBOPACK__imported__module__$5b$project$5d2f$src$2f$components$2f$AdminLeadDetail$2e$tsx__$5b$app$2d$rsc$5d$__$28$client__reference__proxy$29$__);
}),
"[project]/src/components/AdminLogoutButton.tsx [app-rsc] (client reference proxy)", ((__turbopack_context__) => {
"use strict";

__turbopack_context__.s([
    "default",
    ()=>__TURBOPACK__default__export__
]);
// This file is generated by next-core EcmascriptClientReferenceModule.
var __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$server$2f$route$2d$modules$2f$app$2d$page$2f$vendored$2f$rsc$2f$react$2d$server$2d$dom$2d$turbopack$2d$server$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__ = __turbopack_context__.i("[project]/node_modules/next/dist/server/route-modules/app-page/vendored/rsc/react-server-dom-turbopack-server.js [app-rsc] (ecmascript)");
;
const __TURBOPACK__default__export__ = (0, __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$server$2f$route$2d$modules$2f$app$2d$page$2f$vendored$2f$rsc$2f$react$2d$server$2d$dom$2d$turbopack$2d$server$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["registerClientReference"])(function() {
    throw new Error("Attempted to call the default export of [project]/src/components/AdminLogoutButton.tsx from the server, but it's on the client. It's not possible to invoke a client function from the server, it can only be rendered as a Component or passed to props of a Client Component.");
}, "[project]/src/components/AdminLogoutButton.tsx", "default");
}),
"[project]/src/components/AdminLogoutButton.tsx [app-rsc] (client reference proxy) <module evaluation>", ((__turbopack_context__) => {
"use strict";

__turbopack_context__.s([
    "default",
    ()=>__TURBOPACK__default__export__
]);
// This file is generated by next-core EcmascriptClientReferenceModule.
var __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$server$2f$route$2d$modules$2f$app$2d$page$2f$vendored$2f$rsc$2f$react$2d$server$2d$dom$2d$turbopack$2d$server$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__ = __turbopack_context__.i("[project]/node_modules/next/dist/server/route-modules/app-page/vendored/rsc/react-server-dom-turbopack-server.js [app-rsc] (ecmascript)");
;
const __TURBOPACK__default__export__ = (0, __TURBOPACK__imported__module__$5b$project$5d2f$node_modules$2f$next$2f$dist$2f$server$2f$route$2d$modules$2f$app$2d$page$2f$vendored$2f$rsc$2f$react$2d$server$2d$dom$2d$turbopack$2d$server$2e$js__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["registerClientReference"])(function() {
    throw new Error("Attempted to call the default export of [project]/src/components/AdminLogoutButton.tsx <module evaluation> from the server, but it's on the client. It's not possible to invoke a client function from the server, it can only be rendered as a Component or passed to props of a Client Component.");
}, "[project]/src/components/AdminLogoutButton.tsx <module evaluation>", "default");
}),
"[project]/src/components/AdminLogoutButton.tsx [app-rsc] (ecmascript)", ((__turbopack_context__) => {
"use strict";

var __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$components$2f$AdminLogoutButton$2e$tsx__$5b$app$2d$rsc$5d$__$28$client__reference__proxy$29$__$3c$module__evaluation$3e$__ = __turbopack_context__.i("[project]/src/components/AdminLogoutButton.tsx [app-rsc] (client reference proxy) <module evaluation>");
var __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$components$2f$AdminLogoutButton$2e$tsx__$5b$app$2d$rsc$5d$__$28$client__reference__proxy$29$__ = __turbopack_context__.i("[project]/src/components/AdminLogoutButton.tsx [app-rsc] (client reference proxy)");
;
__turbopack_context__.n(__TURBOPACK__imported__module__$5b$project$5d2f$src$2f$components$2f$AdminLogoutButton$2e$tsx__$5b$app$2d$rsc$5d$__$28$client__reference__proxy$29$__);
}),
"[project]/src/lib/admin-access.ts [app-rsc] (ecmascript)", ((__turbopack_context__) => {
"use strict";

/** Shared admin allowlist for CRM mini-app API and admin bot. */ __turbopack_context__.s([
    "getAdminTelegramIds",
    ()=>getAdminTelegramIds,
    "getAdminTelegramUsernames",
    ()=>getAdminTelegramUsernames,
    "isAdminAllowlistConfigured",
    ()=>isAdminAllowlistConfigured,
    "isAdminTelegramUser",
    ()=>isAdminTelegramUser
]);
function getAdminTelegramIds() {
    const raw = process.env.CRM_ADMIN_TELEGRAM_IDS ?? "";
    return new Set(raw.split(",").map((part)=>Number(part.trim())).filter((id)=>Number.isFinite(id) && id > 0));
}
function getAdminTelegramUsernames() {
    const raw = process.env.CRM_ADMIN_TELEGRAM_USERNAMES ?? "";
    return new Set(raw.split(",").map((part)=>part.trim().replace(/^@/, "").toLowerCase()).filter(Boolean));
}
function isAdminAllowlistConfigured() {
    return getAdminTelegramIds().size > 0 || getAdminTelegramUsernames().size > 0;
}
function isAdminTelegramUser(user) {
    if (!user?.id) return false;
    const allowedIds = getAdminTelegramIds();
    const allowedUsernames = getAdminTelegramUsernames();
    if (allowedIds.size === 0 && allowedUsernames.size === 0) {
        return ("TURBOPACK compile-time value", "development") !== "production";
    }
    if (allowedIds.has(user.id)) return true;
    const username = user.username?.trim().toLowerCase();
    return Boolean(username && allowedUsernames.has(username));
}
}),
"[project]/src/lib/admin-auth.ts [app-rsc] (ecmascript) <locals>", ((__turbopack_context__) => {
"use strict";

__turbopack_context__.s([
    "authorizeAdminFromRequest",
    ()=>authorizeAdminFromRequest,
    "getInitDataFromRequest",
    ()=>getInitDataFromRequest,
    "isAnyAdminAuthConfigured",
    ()=>isAnyAdminAuthConfigured,
    "isTelegramAdminAuthConfigured",
    ()=>isTelegramAdminAuthConfigured
]);
var __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$admin$2d$access$2e$ts__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__ = __turbopack_context__.i("[project]/src/lib/admin-access.ts [app-rsc] (ecmascript)");
var __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$password$2d$auth$2e$ts__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__ = __turbopack_context__.i("[project]/src/lib/password-auth.ts [app-rsc] (ecmascript)");
var __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$telegram$2e$ts__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__ = __turbopack_context__.i("[project]/src/lib/telegram.ts [app-rsc] (ecmascript)");
;
;
;
;
function isTelegramAdminAuthConfigured() {
    if (!process.env.ADMIN_BOT_TOKEN?.trim() || !(0, __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$password$2d$auth$2e$ts__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["sessionSecretConfigured"])()) return false;
    // Production requires an explicit allowlist; local may rely on isAdminTelegramUser() open mode.
    if (("TURBOPACK compile-time value", "development") === "production" && !(0, __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$admin$2d$access$2e$ts__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["isAdminAllowlistConfigured"])()) //TURBOPACK unreachable
    ;
    return true;
}
function isAnyAdminAuthConfigured() {
    return (0, __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$password$2d$auth$2e$ts__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["isPasswordAuthConfigured"])() || isTelegramAdminAuthConfigured();
}
function getInitDataFromRequest(request) {
    return request.headers.get("x-telegram-init-data") || "";
}
function authorizeAdminFromRequest(request) {
    if (!isAnyAdminAuthConfigured()) {
        return {
            ok: false,
            status: 503,
            error: "Вход не настроен"
        };
    }
    const cookieToken = (0, __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$password$2d$auth$2e$ts__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["getCookieValue"])(request.headers.get("cookie"), __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$password$2d$auth$2e$ts__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["AGENT_ADMIN_COOKIE"]);
    if ((0, __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$password$2d$auth$2e$ts__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["verifyPasswordSessionToken"])(cookieToken)) {
        return {
            ok: true
        };
    }
    const initData = getInitDataFromRequest(request);
    const botToken = process.env.ADMIN_BOT_TOKEN?.trim() || "";
    if (initData && botToken) {
        if (!(0, __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$telegram$2e$ts__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["validateTelegramInitData"])(initData, botToken)) {
            return {
                ok: false,
                status: 403,
                error: "Недействительная сессия Telegram"
            };
        }
        const user = (0, __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$telegram$2e$ts__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["parseTelegramUser"])(initData);
        if (!(0, __TURBOPACK__imported__module__$5b$project$5d2f$src$2f$lib$2f$admin$2d$access$2e$ts__$5b$app$2d$rsc$5d$__$28$ecmascript$29$__["isAdminTelegramUser"])(user)) {
            return {
                ok: false,
                status: 403,
                error: "Доступ запрещён"
            };
        }
        return {
            ok: true,
            user: user ?? undefined
        };
    }
    return {
        ok: false,
        status: 403,
        error: "Требуется вход"
    };
}
}),
"[project]/src/lib/password-auth.ts [app-rsc] (ecmascript)", ((__turbopack_context__) => {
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
"[project]/src/lib/telegram.ts [app-rsc] (ecmascript)", ((__turbopack_context__) => {
"use strict";

__turbopack_context__.s([
    "buildInitDataForTests",
    ()=>buildInitDataForTests,
    "displayNameFromTelegramUser",
    ()=>displayNameFromTelegramUser,
    "isInitDataFresh",
    ()=>isInitDataFresh,
    "parseTelegramUser",
    ()=>parseTelegramUser,
    "validateTelegramInitData",
    ()=>validateTelegramInitData
]);
var __TURBOPACK__imported__module__$5b$externals$5d2f$crypto__$5b$external$5d$__$28$crypto$2c$__cjs$29$__ = __turbopack_context__.i("[externals]/crypto [external] (crypto, cjs)");
;
const DEFAULT_INIT_DATA_MAX_AGE_SEC = 86_400;
function parseTelegramUser(initData) {
    try {
        const userJson = new URLSearchParams(initData).get("user");
        if (!userJson) return null;
        return JSON.parse(userJson);
    } catch  {
        return null;
    }
}
function isInitDataFresh(initData, maxAgeSec = DEFAULT_INIT_DATA_MAX_AGE_SEC) {
    const authDate = new URLSearchParams(initData).get("auth_date");
    if (!authDate) return false;
    const timestamp = Number(authDate);
    if (!Number.isFinite(timestamp)) return false;
    const nowSec = Math.floor(Date.now() / 1000);
    return nowSec - timestamp >= 0 && nowSec - timestamp <= maxAgeSec;
}
function validateTelegramInitData(initData, botToken) {
    const params = new URLSearchParams(initData);
    const hash = params.get("hash");
    if (!hash) return false;
    params.delete("hash");
    const dataCheckString = [
        ...params.entries()
    ].sort(([a], [b])=>a.localeCompare(b)).map(([key, value])=>`${key}=${value}`).join("\n");
    const secretKey = __TURBOPACK__imported__module__$5b$externals$5d2f$crypto__$5b$external$5d$__$28$crypto$2c$__cjs$29$__["default"].createHmac("sha256", "WebAppData").update(botToken).digest();
    const calculatedHash = __TURBOPACK__imported__module__$5b$externals$5d2f$crypto__$5b$external$5d$__$28$crypto$2c$__cjs$29$__["default"].createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
    if (hash.length !== calculatedHash.length) return false;
    if (!__TURBOPACK__imported__module__$5b$externals$5d2f$crypto__$5b$external$5d$__$28$crypto$2c$__cjs$29$__["default"].timingSafeEqual(Buffer.from(hash), Buffer.from(calculatedHash))) return false;
    return isInitDataFresh(initData);
}
function displayNameFromTelegramUser(user) {
    if (!user) return "";
    const parts = [
        user.first_name,
        user.last_name
    ].filter(Boolean);
    return parts.join(" ").trim();
}
function buildInitDataForTests(botToken, fields) {
    const params = new URLSearchParams(fields);
    const dataCheckString = [
        ...params.entries()
    ].sort(([a], [b])=>a.localeCompare(b)).map(([key, value])=>`${key}=${value}`).join("\n");
    const secretKey = __TURBOPACK__imported__module__$5b$externals$5d2f$crypto__$5b$external$5d$__$28$crypto$2c$__cjs$29$__["default"].createHmac("sha256", "WebAppData").update(botToken).digest();
    const hash = __TURBOPACK__imported__module__$5b$externals$5d2f$crypto__$5b$external$5d$__$28$crypto$2c$__cjs$29$__["default"].createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
    params.set("hash", hash);
    return params.toString();
}
}),
];

//# sourceMappingURL=%5Broot-of-the-server%5D__1fg7ab2._.js.map