"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { ImagePlus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ThunderLoader } from "@/components/ui/thunder-loader";

interface BrandingFormProps {
  initialName: string;
  initialTagline: string;
  initialLogoUrl: string | null;
  initialBackgroundImageUrl: string | null;
  initialBackgroundOpacity: number;
  initialDashboardLogoSizePx: number;
}

export function BrandingForm({
  initialName,
  initialTagline,
  initialLogoUrl,
  initialBackgroundImageUrl,
  initialBackgroundOpacity,
  initialDashboardLogoSizePx,
}: BrandingFormProps) {
  const router = useRouter();
  const [name, setName] = React.useState(initialName);
  const [tagline, setTagline] = React.useState(initialTagline);
  const [logoUrl, setLogoUrl] = React.useState(initialLogoUrl);
  const [backgroundImageUrl, setBackgroundImageUrl] = React.useState(initialBackgroundImageUrl);
  const [backgroundOpacity, setBackgroundOpacity] = React.useState(initialBackgroundOpacity);
  const [dashboardLogoSizePx, setDashboardLogoSizePx] = React.useState(initialDashboardLogoSizePx);
  const [savingText, setSavingText] = React.useState(false);
  const [savingOpacity, setSavingOpacity] = React.useState(false);
  const [savingLogoSize, setSavingLogoSize] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const [bgUploading, setBgUploading] = React.useState(false);
  const [message, setMessage] = React.useState<{ type: "ok" | "err"; text: string } | null>(null);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const bgFileRef = React.useRef<HTMLInputElement>(null);

  async function saveText(event: React.FormEvent) {
    event.preventDefault();
    setSavingText(true);
    setMessage(null);
    try {
      const res = await fetch("/api/settings/branding", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ app_name: name, app_tagline: tagline }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message ?? "Could not save.");
      setMessage({ type: "ok", text: "Saved — your workspace name is updated." });
      router.refresh();
    } catch (err) {
      setMessage({ type: "err", text: err instanceof Error ? err.message : "Could not save." });
    } finally {
      setSavingText(false);
    }
  }

  async function onFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setMessage(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/settings/branding/logo", { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message ?? "Upload failed.");
      setLogoUrl(json.logo_url as string);
      setMessage({ type: "ok", text: "Logo uploaded." });
      router.refresh();
    } catch (err) {
      setMessage({ type: "err", text: err instanceof Error ? err.message : "Upload failed." });
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function onBackgroundFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setBgUploading(true);
    setMessage(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/settings/branding/background", { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message ?? "Upload failed.");
      setBackgroundImageUrl(json.background_image_url as string);
      setMessage({ type: "ok", text: "Background image uploaded." });
      router.refresh();
    } catch (err) {
      setMessage({ type: "err", text: err instanceof Error ? err.message : "Upload failed." });
    } finally {
      setBgUploading(false);
      if (bgFileRef.current) bgFileRef.current.value = "";
    }
  }

  async function removeBackground() {
    setBgUploading(true);
    setMessage(null);
    try {
      const res = await fetch("/api/settings/branding/background", { method: "DELETE" });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message ?? "Could not remove background image.");
      setBackgroundImageUrl(null);
      setMessage({ type: "ok", text: "Background image removed." });
      router.refresh();
    } catch (err) {
      setMessage({
        type: "err",
        text: err instanceof Error ? err.message : "Could not remove background image.",
      });
    } finally {
      setBgUploading(false);
    }
  }

  const opacitySaveTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const logoSizeSaveTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  function onLogoSizeChange(event: React.ChangeEvent<HTMLInputElement>) {
    const value = Number(event.target.value);
    setDashboardLogoSizePx(value);
    if (logoSizeSaveTimer.current) clearTimeout(logoSizeSaveTimer.current);
    logoSizeSaveTimer.current = setTimeout(() => void saveLogoSize(value), 400);
  }

  async function saveLogoSize(value: number) {
    setSavingLogoSize(true);
    try {
      const res = await fetch("/api/settings/branding", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          app_name: name,
          app_tagline: tagline,
          dashboard_logo_size_px: value,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message ?? "Could not save logo size.");
      router.refresh();
    } catch (err) {
      setMessage({
        type: "err",
        text: err instanceof Error ? err.message : "Could not save logo size.",
      });
    } finally {
      setSavingLogoSize(false);
    }
  }

  function onOpacityChange(event: React.ChangeEvent<HTMLInputElement>) {
    const value = Number(event.target.value);
    setBackgroundOpacity(value);
    if (opacitySaveTimer.current) clearTimeout(opacitySaveTimer.current);
    opacitySaveTimer.current = setTimeout(() => void saveOpacity(value), 400);
  }

  async function saveOpacity(value: number) {
    setSavingOpacity(true);
    try {
      const res = await fetch("/api/settings/branding", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ app_name: name, app_tagline: tagline, background_opacity: value }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message ?? "Could not save fade.");
      router.refresh();
    } catch (err) {
      setMessage({ type: "err", text: err instanceof Error ? err.message : "Could not save fade." });
    } finally {
      setSavingOpacity(false);
    }
  }

  async function removeLogo() {
    setUploading(true);
    setMessage(null);
    try {
      const res = await fetch("/api/settings/branding/logo", { method: "DELETE" });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message ?? "Could not remove logo.");
      setLogoUrl(null);
      setMessage({ type: "ok", text: "Logo removed." });
      router.refresh();
    } catch (err) {
      setMessage({ type: "err", text: err instanceof Error ? err.message : "Could not remove logo." });
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="max-w-2xl space-y-6">
      {message ? (
        <p
          role="status"
          className={message.type === "ok" ? "text-sm text-emerald-600" : "text-sm text-destructive"}
        >
          {message.text}
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Logo</CardTitle>
          <CardDescription>
            Shown in the sidebar, login screen, and centered at the top of the dashboard with your
            tagline. PNG, JPG, WEBP or GIF, up to 1&nbsp;MB.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="flex items-center gap-4">
            <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted">
              {logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={logoUrl} alt="Current logo" className="h-full w-full object-contain" />
              ) : (
                <ImagePlus className="h-6 w-6 text-muted-foreground" />
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                ref={fileRef}
                data-testid="branding-logo-file-input"
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                className="hidden"
                onChange={onFileChange}
              />
              <Button
                data-testid="branding-logo-upload-button"
                type="button"
                variant="outline"
                disabled={uploading}
                onClick={() => fileRef.current?.click()}
              >
                {uploading ? <ThunderLoader className="h-4 w-4" /> : <ImagePlus className="h-4 w-4" />}
                {logoUrl ? "Replace logo" : "Upload logo"}
              </Button>
              {logoUrl ? (
                <Button data-testid="branding-logo-remove-button" type="button" variant="outline" disabled={uploading} onClick={removeLogo}>
                  <Trash2 className="h-4 w-4" />
                  Remove
                </Button>
              ) : null}
            </div>
          </div>
          <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Dashboard preview
            </p>
            <div className="flex flex-col items-center py-2 text-center">
              {logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={logoUrl}
                  alt=""
                  className="max-w-full object-contain"
                  style={{ height: dashboardLogoSizePx, width: "auto" }}
                />
              ) : (
                <p className="text-sm font-semibold text-foreground">{name || "Workspace name"}</p>
              )}
              <p className="mt-2 max-w-md text-sm text-muted-foreground">
                {tagline.trim() || "Your custom tagline appears here"}
              </p>
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label htmlFor="dashboard_logo_size_px">Logo size on dashboard</Label>
                <span className="text-sm text-muted-foreground">
                  {dashboardLogoSizePx}px {savingLogoSize ? "· saving…" : ""}
                </span>
              </div>
              <input
                id="dashboard_logo_size_px"
                data-testid="branding-dashboard-logo-size"
                type="range"
                min={32}
                max={160}
                step={4}
                value={dashboardLogoSizePx}
                onChange={onLogoSizeChange}
                disabled={!logoUrl}
                className="w-full"
              />
              <p className="text-xs text-muted-foreground">
                Drag to make the dashboard logo smaller or larger. Upload a logo first to enable this
                control.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Dashboard background</CardTitle>
          <CardDescription>
            An optional image shown faded behind the dashboard. PNG, JPG, WEBP or GIF, up to 5&nbsp;MB.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-4">
            <div className="flex h-16 w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted">
              {backgroundImageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={backgroundImageUrl}
                  alt="Current background"
                  className="h-full w-full object-cover"
                />
              ) : (
                <ImagePlus className="h-6 w-6 text-muted-foreground" />
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                ref={bgFileRef}
                data-testid="branding-background-file-input"
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                className="hidden"
                onChange={onBackgroundFileChange}
              />
              <Button
                data-testid="branding-background-upload-button"
                type="button"
                variant="outline"
                disabled={bgUploading}
                onClick={() => bgFileRef.current?.click()}
              >
                {bgUploading ? <ThunderLoader className="h-4 w-4" /> : <ImagePlus className="h-4 w-4" />}
                {backgroundImageUrl ? "Replace image" : "Upload image"}
              </Button>
              {backgroundImageUrl ? (
                <Button data-testid="branding-background-remove-button" type="button" variant="outline" disabled={bgUploading} onClick={removeBackground}>
                  <Trash2 className="h-4 w-4" />
                  Remove
                </Button>
              ) : null}
            </div>
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label htmlFor="background_opacity">Fade</Label>
              <span className="text-sm text-muted-foreground">
                {backgroundOpacity}% {savingOpacity ? "· saving…" : ""}
              </span>
            </div>
            <input
              id="background_opacity"
              type="range"
              min={0}
              max={100}
              value={backgroundOpacity}
              onChange={onOpacityChange}
              disabled={!backgroundImageUrl}
              className="w-full"
            />
            <p className="text-xs text-muted-foreground">
              Lower values keep the image subtle; higher values make it more visible.
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Name &amp; tagline</CardTitle>
          <CardDescription>
            The workspace name appears in the sidebar, the login screen and the browser tab. The
            tagline is shown centered below your logo on the dashboard.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={saveText} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="app_name">Workspace name</Label>
              <Input
                id="app_name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={60}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="app_tagline">Tagline</Label>
              <Input
                id="app_tagline"
                value={tagline}
                onChange={(event) => setTagline(event.target.value)}
                maxLength={120}
                placeholder="Ecommerce Operations Hub"
              />
            </div>
            <Button data-testid="branding-save-changes-button" type="submit" disabled={savingText} className="gap-2">
              {savingText ? <ThunderLoader className="h-4 w-4" /> : null}
              Save changes
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
