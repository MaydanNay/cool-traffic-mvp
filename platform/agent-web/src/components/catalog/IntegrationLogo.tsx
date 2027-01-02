import type { IntegrationId } from "@/lib/catalog-integrations";

/** Компактные векторные логотипы сервисов для карточек и блока экосистемы каталога. */
export default function IntegrationLogo({
  id,
  size = 16,
}: {
  id: IntegrationId | "facebook" | "autopost";
  size?: number;
}) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    xmlns: "http://www.w3.org/2000/svg",
    "aria-hidden": true as const,
    className: "mcat-svg-logo",
  };

  switch (id) {
    case "whatsapp":
      return (
        <svg {...common}>
          <path
            fill="#25D366"
            d="M12 2a9.95 9.95 0 0 0-8.6 14.95L2 22l5.2-1.36A9.95 9.95 0 1 0 12 2Z"
          />
          <path
            fill="#fff"
            fillRule="evenodd"
            clipRule="evenodd"
            d="M17.47 14.38c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.16-.17.2-.35.22-.64.07-.3-.15-1.26-.46-2.39-1.48-.88-.79-1.48-1.76-1.65-2.06-.17-.3-.02-.46.13-.6.13-.14.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.08-.15-.67-1.61-.92-2.21-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48 0 1.46 1.07 2.88 1.21 3.07.15.2 2.1 3.2 5.08 4.49.71.3 1.26.49 1.69.62.71.23 1.36.2 1.87.12.57-.09 1.76-.72 2.01-1.41.25-.7.25-1.29.17-1.42-.07-.12-.27-.2-.57-.35Z"
          />
        </svg>
      );

    case "instagram":
      return (
        <svg {...common} viewBox="0 0 28 28">
          <defs>
            <linearGradient id="mcat-ig-grad" x1="0" y1="1" x2="1" y2="0">
              <stop offset="0" stopColor="#FFDD55" />
              <stop offset="0.5" stopColor="#E1306C" />
              <stop offset="1" stopColor="#5B51D8" />
            </linearGradient>
          </defs>
          <rect x="1.5" y="1.5" width="25" height="25" rx="6.5" fill="url(#mcat-ig-grad)" />
          <rect
            x="6.5"
            y="6.5"
            width="15"
            height="15"
            rx="4.6"
            stroke="#fff"
            strokeWidth="2"
          />
          <circle cx="14" cy="14" r="3.6" stroke="#fff" strokeWidth="2" />
          <circle cx="18.6" cy="9.4" r="1.2" fill="#fff" />
        </svg>
      );

    case "telegram":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="10" fill="#26A5E4" />
          <path
            fill="#fff"
            d="m16.9 7.6-1.9 9c-.14.63-.52.78-1.05.49l-2.9-2.14-1.4 1.35c-.15.15-.28.28-.58.28l.2-2.95 5.38-4.86c.23-.2-.05-.32-.36-.12l-6.64 4.18-2.86-.89c-.62-.2-.63-.62.13-.92L16.1 6.7c.52-.19.97.12.8.9Z"
          />
        </svg>
      );

    case "wazzup":
      return (
        <svg {...common}>
          <rect x="2" y="2" width="20" height="20" rx="5.5" fill="#21BA4C" />
          <path
            d="M5.6 8.2h2.25l1.65 5.45 1.75-5.45h1.5l1.75 5.45 1.65-5.45h2.25l-2.75 8.1h-2.1L12 11.45l-1.55 4.85h-2.1L5.6 8.2Z"
            fill="#fff"
          />
        </svg>
      );

    case "threads":
      return (
        <svg {...common} viewBox="0 0 28 28">
          <rect
            x="1.5"
            y="1.5"
            width="25"
            height="25"
            rx="6.5"
            fill="#101010"
            stroke="rgba(255,255,255,0.22)"
            strokeWidth="1.1"
          />
          <g fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round">
            <circle cx="14" cy="14" r="3.6" />
            <path d="M17.6 10.4v4.8c0 3.2 4.4 2.6 4.4-1.2a8 8 0 1 0-3.4 6.5" />
          </g>
        </svg>
      );

    case "linkedin":
      return (
        <svg {...common} viewBox="0 0 48 48">
          <rect x="2" y="2" width="44" height="44" rx="9" fill="#0A66C2" />
          <path
            fill="#fff"
            d="M14.2 19.6h4.3V34h-4.3V19.6zm2.15-6.9c1.38 0 2.5 1.12 2.5 2.5s-1.12 2.5-2.5 2.5-2.5-1.12-2.5-2.5 1.12-2.5 2.5-2.5zM21.8 19.6h4.12v1.97h.06c.57-1.09 1.97-2.24 4.06-2.24 4.34 0 5.14 2.86 5.14 6.58V34h-4.3v-6.9c0-1.65-.03-3.76-2.29-3.76-2.3 0-2.65 1.79-2.65 3.64V34h-4.14V19.6z"
          />
        </svg>
      );

    case "x":
      return (
        <svg {...common} viewBox="0 0 28 28">
          <rect
            x="1.5"
            y="1.5"
            width="25"
            height="25"
            rx="6.5"
            fill="#101010"
            stroke="rgba(255,255,255,0.22)"
            strokeWidth="1.1"
          />
          <g fill="none" stroke="#fff">
            <path d="M8 7.5h3.2L20 20.5h-3.2z" strokeWidth="1.6" strokeLinejoin="round" />
            <path d="M19.6 7.5l-4.9 5.4M8.4 20.5l5-5.6" strokeWidth="1.8" strokeLinecap="round" />
          </g>
        </svg>
      );

    case "youtube":
      return (
        <svg {...common}>
          <rect x="2" y="5" width="20" height="14" rx="4" fill="#FF3B30" />
          <path fill="#fff" d="m10 9 5.5 3L10 15V9Z" />
        </svg>
      );

    case "amocrm":
      return (
        <svg {...common}>
          <rect x="1.5" y="3" width="21" height="18" rx="5" fill="#339DC8" />
          <text
            x="12"
            y="12.2"
            fill="#fff"
            fontFamily="system-ui, -apple-system, sans-serif"
            fontSize="8.2"
            fontWeight="700"
            letterSpacing="-0.3"
            textAnchor="middle"
            dominantBaseline="central"
          >
            amo
          </text>
        </svg>
      );

    case "bitrix24":
      return (
        <svg {...common}>
          <rect x="1.5" y="3" width="21" height="18" rx="5" fill="#2FC6F6" />
          <text
            x="12"
            y="12.2"
            fill="#0A2230"
            fontFamily="system-ui, -apple-system, sans-serif"
            fontSize="10.2"
            fontWeight="800"
            letterSpacing="-0.4"
            textAnchor="middle"
            dominantBaseline="central"
          >
            24
          </text>
        </svg>
      );

    case "sip":
      return (
        <svg {...common}>
          <path
            d="M6.4 5.2c.5-.5 1.3-.5 1.8 0l2.1 2.1c.5.5.5 1.2.1 1.7l-1.1 1.3c1 1.9 2.5 3.4 4.4 4.4l1.3-1.1c.5-.4 1.2-.4 1.7.1l2.1 2.1c.5.5.5 1.3 0 1.8l-1.1 1.1c-.9.9-2.2 1.2-3.4.7-4.4-1.8-8-5.4-9.8-9.8-.5-1.2-.2-2.5.7-3.4l1.1-1.1Z"
            fill="#E06D28"
          />
          <path
            d="M14 5.5a5 5 0 0 1 4.5 4.5M14 8.5a2 2 0 0 1 1.5 1.5"
            stroke="#E06D28"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      );

    case "meta-ads":
      return (
        <svg {...common}>
          <path
            d="M6.9 15.8c-1.7 0-2.9-1.3-2.9-3.3 0-2.4 1.5-4.8 3.5-4.8 1.5 0 2.7 1.1 4.1 3.3l.4.6.4-.6c1.4-2.2 2.6-3.3 4.1-3.3 2 0 3.5 2.4 3.5 4.8 0 2-1.2 3.3-2.9 3.3-1.5 0-2.6-1-4-3.1l-1.1-1.7-1.1 1.7c-1.4 2.1-2.5 3.1-4 3.1Z"
            stroke="#0081FB"
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "twogis":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="10" fill="#6BC12D" />
          <text
            x="12"
            y="12.4"
            fill="#fff"
            fontFamily="system-ui, -apple-system, sans-serif"
            fontSize="12.5"
            fontWeight="800"
            textAnchor="middle"
            dominantBaseline="central"
          >
            2
          </text>
        </svg>
      );

    case "google-maps":
      return (
        <svg {...common}>
          <path
            d="M12 2.5a6.8 6.8 0 0 0-6.8 6.8c0 5.1 6.8 12.2 6.8 12.2s6.8-7.1 6.8-12.2A6.8 6.8 0 0 0 12 2.5Z"
            fill="#34A853"
          />
          <path
            d="M12 2.5a6.8 6.8 0 0 0-5.9 3.4l4.1 3.4 5.9-4.1A6.77 6.77 0 0 0 12 2.5Z"
            fill="#EA4335"
          />
          <path
            d="M16.1 5.2 10.2 9.3l3.6 3 4.8-3.4a6.8 6.8 0 0 0-2.5-3.7Z"
            fill="#4285F4"
          />
          <circle cx="12" cy="9.3" r="2.7" fill="#fff" />
        </svg>
      );

    case "yandex-maps":
      return (
        <svg {...common}>
          <path
            d="M12 2.5a6.8 6.8 0 0 0-6.8 6.8c0 5.1 6.8 12.2 6.8 12.2s6.8-7.1 6.8-12.2A6.8 6.8 0 0 0 12 2.5Z"
            fill="#FC3F1D"
          />
          <circle cx="12" cy="9.3" r="2.8" fill="#fff" />
        </svg>
      );

    case "tilda":
      return (
        <svg {...common}>
          <circle
            cx="12"
            cy="12"
            r="9.8"
            fill="#101010"
            stroke="rgba(255,255,255,0.22)"
            strokeWidth="1"
          />
          <path
            d="M7.6 10.2c.6-1.3 1.7-1.9 2.9-1.4 1.1.4 1.9 1.1 3 1.1.9 0 1.6-.4 2.2-1.2"
            stroke="#fff"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
          <path d="M11.6 10.4v6.2" stroke="#fff" strokeWidth="1.75" strokeLinecap="round" />
        </svg>
      );

    case "taplink":
      return (
        <svg {...common}>
          <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill="#7C5CFF" />
          <path
            d="M7.2 8.2h9.6M12 8.2v8.2"
            stroke="#fff"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        </svg>
      );

    case "marquiz":
      return (
        <svg {...common}>
          <rect x="2" y="2" width="20" height="20" rx="5.5" fill="#D34085" />
          <path
            d="M6.6 16.4V7.8h2l3.4 5.2 3.4-5.2h2v8.6h-2v-5.1L12 16.2l-3.4-4.9v5.1h-2Z"
            fill="#fff"
          />
        </svg>
      );

    case "google-sheets":
      return (
        <svg {...common}>
          <rect x="3" y="2.5" width="18" height="19" rx="3.2" fill="#0F9D58" />
          <rect x="6.2" y="7.2" width="11.6" height="9.6" rx="1" stroke="#fff" strokeWidth="1.5" />
          <path d="M6.2 12h11.6M12 7.2v9.6" stroke="#fff" strokeWidth="1.5" />
        </svg>
      );

    case "google-calendar":
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="17" rx="3.5" fill="#4285F4" />
          <rect x="6" y="7" width="12" height="11" rx="1.6" fill="#fff" />
          <path d="M8 2.5v3M16 2.5v3" stroke="#93C5FD" strokeWidth="1.8" strokeLinecap="round" />
          <text
            x="12"
            y="12.9"
            fill="#1D4ED8"
            fontFamily="system-ui, -apple-system, sans-serif"
            fontSize="8"
            fontWeight="800"
            textAnchor="middle"
            dominantBaseline="central"
          >
            31
          </text>
        </svg>
      );

    case "google-drive":
      return (
        <svg {...common}>
          <path d="M8.6 3.5h6.8l6 10.4h-6.8L8.6 3.5Z" fill="#FBBC04" />
          <path d="m2.6 13.9 3.4 6 6-10.4L8.6 3.5l-6 10.4Z" fill="#0F9D58" />
          <path d="M6 19.9h12l3.4-6H9.4l-3.4 6Z" fill="#4285F4" />
        </svg>
      );

    case "1c":
      return (
        <svg {...common}>
          <rect x="1.5" y="3" width="21" height="18" rx="4.5" fill="#FFCC00" />
          <text
            x="12"
            y="12.4"
            fill="#1C1C1D"
            fontFamily="system-ui, -apple-system, sans-serif"
            fontSize="10.2"
            fontWeight="800"
            letterSpacing="-0.3"
            textAnchor="middle"
            dominantBaseline="central"
          >
            1С
          </text>
        </svg>
      );

    case "email":
      return (
        <svg {...common}>
          <rect x="2" y="2" width="20" height="20" rx="5.5" fill="#4B5563" />
          <rect x="5.5" y="7" width="13" height="10" rx="1.8" stroke="#fff" strokeWidth="1.6" />
          <path
            d="m6.4 8.2 5.6 4.4 5.6-4.4"
            stroke="#fff"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "webhook":
      return (
        <svg {...common}>
          <path
            d="m9.5 7.5-4.2 4.5 4.2 4.5M14.5 7.5l4.2 4.5-4.2 4.5"
            stroke="#E06D28"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="12" cy="12" r="1.5" fill="#E06D28" />
        </svg>
      );

    case "facebook":
      return (
        <svg {...common} viewBox="0 0 28 28">
          <rect x="1.5" y="1.5" width="25" height="25" rx="6.5" fill="#1877F2" />
          <path
            fill="#fff"
            d="M15.6 26.5v-8.8h2.9l.45-3.3H15.6v-2.1c0-.95.28-1.6 1.65-1.6h1.75V7.75c-.3-.04-1.35-.13-2.55-.13-2.55 0-4.3 1.55-4.3 4.4v2.38H9.25v3.3h2.9v8.8Z"
          />
        </svg>
      );

    case "autopost":
      return (
        <svg {...common}>
          <rect x="2" y="2" width="20" height="20" rx="5.5" fill="#D96B27" />
          <rect x="5.5" y="6.8" width="13" height="11.2" rx="2" stroke="#fff" strokeWidth="1.6" />
          <path d="M8.5 5v2.4M15.5 5v2.4" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" />
          <path
            d="m10 13 2-2 2 2M12 11v4.4"
            stroke="#fff"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
  }
}
