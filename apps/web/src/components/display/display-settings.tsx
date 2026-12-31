"use client";

import { useEffect, useRef, useState } from "react";
import { ImageIcon, SlidersHorizontal } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { cn } from "@/lib/utils";
import { ThemeSwitch } from "@/components/theme/theme-toggle";
import { clearPhoto, openPhoto, refusePhoto, resetDisplay, setBlur, setDensity, setSurface, setTint, type Surface } from "@/lib/display/store";
import { PHOTO_TYPES } from "@/lib/display/photo";
import { useDisplay } from "./use-display";

function Group<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, string, boolean?])[]; onChange: (v: T) => void }) {
  return (
    <fieldset className="min-w-0">
      <legend className="os-caps mb-1.5">{label}</legend>
      <div className="os-switches flex w-full" role="group">
        {options.map(([id, text, disabled]) => (
          <button key={id} type="button" aria-pressed={value === id} disabled={disabled} onClick={() => onChange(id)} className="os-switch flex-1">
            {text}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function Range({ id, label, value, max, unit, onChange }: { id: string; label: string; value: number; max: number; unit: string; onChange: (v: number) => void }) {
  return (
    <div className="grid grid-cols-[1fr_auto] items-center">
      <label htmlFor={id} className="text-sm font-semibold">{label}</label>
      <output htmlFor={id} className="text-xs tabular-nums text-muted-foreground">{value}{unit}</output>
      <input id={id} type="range" min={0} max={max} value={value} aria-valuetext={`${value}${unit}`} onChange={(e) => onChange(Number(e.target.value))} className="os-range col-span-2 h-8 w-full" />
    </div>
  );
}

/** A small copy of the photo on screen. */
function Preview() {
  const { photo, revision } = useDisplay();
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && photo && photo.width) el.getContext("2d")?.drawImage(photo, 0, 0, el.width, el.height);
  }, [photo, revision]);
  return <canvas ref={ref} width={136} height={108} aria-hidden className="h-[54px] w-[68px] flex-none rounded-lg" />;
}

function Panel({ onDone }: { onDone: () => void }) {
  const d = useDisplay();
  const input = useRef<HTMLInputElement>(null);
  const [dropping, setDropping] = useState(false);
  const pick = () => input.current?.click();
  return (
    <div className="space-y-4">
      <div>
        <p className="os-caps mb-1.5">Appearance</p>
        <ThemeSwitch />
      </div>
      <Group<Surface> label="Background" value={d.surface} onChange={(v) => (v === "photo" && !d.photo ? pick() : setSurface(v))} options={[["glass", "Glass"], ["photo", "Wallpaper"], ["solid", "Solid"]]} />
      <div
        data-testid="photo-drop"
        className={cn("os-picker flex items-center gap-3", dropping && "os-picker-over")}
        onDragOver={(e) => {
          e.preventDefault();
          setDropping(true);
        }}
        onDragLeave={() => setDropping(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDropping(false);
          const files = e.dataTransfer.files;
          if (files.length > 1) return refusePhoto("Choose one image at a time.");
          if (files[0]) void openPhoto(files[0]);
        }}
      >
        {d.photo ? <Preview /> : null}
        <button type="button" onClick={pick} className={cn("os-pick inline-flex min-h-11 items-center justify-center gap-2 font-semibold text-primary", !d.photo && "flex-1")}>
          <ImageIcon className="h-4 w-4" aria-hidden />
          {d.loading ? "Opening image…" : d.photo ? "Replace image" : "Choose wallpaper"}
        </button>
        {d.photo ? (
          <button type="button" onClick={clearPhoto} className="ml-auto min-h-11 text-sm text-muted-foreground hover:text-foreground hover:underline">
            Remove
          </button>
        ) : null}
        <input
          ref={input}
          type="file"
          accept={PHOTO_TYPES}
          aria-label="Choose a wallpaper image from this device"
          className="sr-only"
          tabIndex={-1}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void openPhoto(file);
          }}
        />
      </div>
      <p role="status" aria-live="polite" className="text-sm font-semibold text-destructive empty:hidden">{d.notice}</p>
      {d.surface === "photo" ? (
        <div className="space-y-1">
          <Range id="os-blur" label="Blur" value={d.blur} max={44} unit=" px" onChange={setBlur} />
          <Range id="os-tint" label="Theme tint" value={d.tint} max={85} unit="%" onChange={setTint} />
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {d.photo ? "This image stays in this tab. It is cleared when you reload or sign out." : "Choose or drop a JPG, PNG or WebP. The image stays in this tab."}
      </p>
      <div className="os-density-choice">
        <Group label="Spacing" value={d.density} onChange={setDensity} options={[["comfortable", "Comfortable"], ["compact", "Compact"]]} />
      </div>
      <div className="flex items-center justify-between border-t border-border pt-3">
        <button type="button" onClick={resetDisplay} className="min-h-11 text-sm font-semibold text-primary hover:underline">Reset display</button>
        <button type="button" onClick={onDone} className="os-done min-h-11 rounded-xl bg-primary px-6 text-sm font-semibold text-primary-foreground">Done</button>
      </div>
    </div>
  );
}

/** The top-bar button (and, with `variant="quick"`, the Wallpaper button on My Day) that opens the Display panel. */
export function DisplaySettings({ variant = "icon", className }: { variant?: "icon" | "quick"; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-label={variant === "icon" ? "Display and wallpaper" : undefined} title={variant === "icon" ? "Display and wallpaper" : undefined} className={cn(variant === "icon" ? "os-top-ctl inline-flex h-9 w-9 flex-none" : "os-paper-quick", className)}>
        {variant === "icon" ? <SlidersHorizontal className="h-4 w-4" aria-hidden /> : <><ImageIcon className="h-4 w-4 text-primary" aria-hidden />Wallpaper</>}
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title="Display">
        <Panel onDone={() => setOpen(false)} />
      </Modal>
    </>
  );
}
