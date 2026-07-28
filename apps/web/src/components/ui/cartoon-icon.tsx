"use client";

import { cn } from "@/lib/utils";

/**
 * Cartoon emoji icons via Twemoji (Twitter's open cartoon emoji set).
 * Client component because the <img> onError fallback cannot live in a
 * Server Component — that crash blanked the production dashboard.
 */
export type CartoonIconName =
  | "money-bag"
  | "cart"
  | "chart"
  | "clock"
  | "truck"
  | "package"
  | "return"
  | "megaphone"
  | "roas"
  | "inbox"
  | "warning"
  | "timer"
  | "coins"
  | "check";

const TWEMOJI_CODE: Record<CartoonIconName, string> = {
  "money-bag": "1f4b0",
  cart: "1f6d2",
  chart: "1f4c8",
  clock: "23f0",
  truck: "1f69a",
  package: "1f4e6",
  return: "1f504",
  megaphone: "1f4e3",
  roas: "1f4ca",
  inbox: "1f4ac",
  warning: "26a0",
  timer: "23f1",
  coins: "1fa99",
  check: "2705",
};

const TWEMOJI_FALLBACK: Record<CartoonIconName, string> = {
  "money-bag": "💰",
  cart: "🛒",
  chart: "📈",
  clock: "⏰",
  truck: "🚚",
  package: "📦",
  return: "🔄",
  megaphone: "📣",
  roas: "📊",
  inbox: "💬",
  warning: "⚠️",
  timer: "⏱️",
  coins: "🪙",
  check: "✅",
};

function twemojiUrl(code: string): string {
  return `https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/${code}.svg`;
}

export function CartoonIcon({
  name,
  size = 28,
  className,
  label,
}: {
  name: CartoonIconName;
  size?: number;
  className?: string;
  label?: string;
}) {
  return (
    <span
      className={cn("cartoon-icon inline-flex shrink-0 items-center justify-center", className)}
      style={{ width: size, height: size }}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={twemojiUrl(TWEMOJI_CODE[name])}
        alt=""
        width={size}
        height={size}
        className="block h-full w-full object-contain"
        loading="lazy"
        decoding="async"
        onError={(event) => {
          const image = event.currentTarget;
          image.style.display = "none";
          const fallback = image.nextElementSibling;
          if (fallback instanceof HTMLElement) fallback.hidden = false;
        }}
      />
      <span className="leading-none" style={{ fontSize: Math.round(size * 0.86) }} hidden>
        {TWEMOJI_FALLBACK[name]}
      </span>
    </span>
  );
}
