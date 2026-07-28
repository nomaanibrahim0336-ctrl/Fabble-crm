"use client";

import * as React from "react";
import { Check } from "lucide-react";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { applyTheme, getStoredTheme, subscribeTheme, type ThemeName } from "@/lib/theme";

const THEME_OPTIONS: {
  value: ThemeName;
  label: string;
  description: string;
  swatch: string;
}[] = [
  {
    value: "light",
    label: "Light",
    description: "Neutral grey canvas, blue accents.",
    swatch: "linear-gradient(135deg, hsl(220 15% 97%), hsl(220 14% 86%))",
  },
  {
    value: "dark",
    label: "Midnight",
    description: "Blue-navy dark.",
    swatch: "linear-gradient(135deg, hsl(222.2 60% 14%), hsl(222.2 84% 4.9%))",
  },
  {
    value: "dark-charcoal",
    label: "Charcoal",
    description: "Neutral graphite dark, no blue cast.",
    swatch: "linear-gradient(135deg, hsl(220 8% 18%), hsl(220 8% 7%))",
  },
  {
    value: "sunset",
    label: "Sunset",
    description: "Warm white canvas, saffron-to-coral accent.",
    swatch: "linear-gradient(135deg, hsl(45 100% 91%), hsl(41 100% 55%), hsl(3 100% 64%))",
  },
  {
    value: "sunset-dark",
    label: "Sunset Dark",
    description: "Dark canvas, same saffron-to-coral accent.",
    swatch: "linear-gradient(135deg, hsl(226 16% 16%), hsl(41 100% 58%), hsl(3 100% 66%))",
  },
  {
    value: "commerce",
    label: "Commerce",
    description: "Shopify Admin style — flat white, teal primary.",
    swatch: "linear-gradient(135deg, #ffffff 40%, #f6f6f7 40% 70%, #008060 70%)",
  },
  {
    value: "commerce-dark",
    label: "Commerce Dark",
    description: "Polaris dark — graphite surfaces, teal primary.",
    swatch: "linear-gradient(135deg, #202123 40%, #0d0d0d 40% 70%, #00a47c 70%)",
  },
  {
    value: "obsidian-dark",
    label: "Obsidian",
    description: "Ultra-dark — pitch-black nav (inverts white on hover), absolute-black cards, ambient glow.",
    swatch: "linear-gradient(180deg, #000000 0% 34%, #121212 34% 100%)",
  },
];

/**
 * Personal appearance preference (spec: Settings → Branding theme picker).
 * Applies instantly on click — this is a per-browser choice (localStorage),
 * not saved to the server, so it never affects what teammates see.
 */
export function ThemePicker() {
  const [theme, setTheme] = React.useState<ThemeName>("light");

  React.useEffect(() => {
    setTheme(getStoredTheme());
    return subscribeTheme(setTheme);
  }, []);

  function select(next: ThemeName) {
    applyTheme(next);
    setTheme(next);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Theme</CardTitle>
        <CardDescription>
          Choose how the CRM looks for you. This is a personal preference saved in this browser only — it
          doesn&apos;t change what your teammates see.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {THEME_OPTIONS.map((option) => {
            const isActive = theme === option.value;
            return (
              <button
                key={option.value}
                type="button"
                onClick={() => select(option.value)}
                aria-pressed={isActive}
                className={cn(
                  "flex flex-col items-start gap-2 rounded-lg border p-3 text-left transition-all hover:border-primary",
                  isActive ? "border-primary ring-2 ring-primary/30" : "border-input",
                )}
              >
                <div
                  className="relative h-14 w-full overflow-hidden rounded-md border"
                  style={{ backgroundImage: option.swatch }}
                >
                  {isActive ? (
                    <span className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-foreground">
                      <Check className="h-3 w-3" />
                    </span>
                  ) : null}
                </div>
                <div>
                  <p className="text-sm font-medium">{option.label}</p>
                  <p className="text-xs text-muted-foreground">{option.description}</p>
                </div>
              </button>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
