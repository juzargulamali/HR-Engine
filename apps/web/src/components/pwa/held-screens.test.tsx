// @vitest-environment jsdom
// QA-3: a save of uncertain outcome is released only by the result of its OWN read, and only when the affected screen's DATA loaded and is on display. Exercised with the real
// connection notice, the real write tracker (the save is lost through the real fetch wrapper), the real controls of three screens and the real "could not load" component.
// The server is simulated by what the test renders after each read; reconciliation is never marked successful by hand.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";

const refresh = vi.fn();
const sent: string[] = []; // the number each page read carried
const cookie = () => document.cookie.match(/os_read=([^;]+)/)?.[1] ?? "";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
const network = vi.fn(async () => { throw new TypeError("Failed to fetch"); }); // the connection: every request is sent and its answer never comes
const lostSave = () => window.fetch("/api/save", { method: "POST", body: "x" }); // rejects: the connection failed after the request was sent
vi.mock("@/lib/actions/attendanceClocking", () => ({ clockIn: () => lostSave(), clockOut: () => lostSave(), switchWorkSegment: () => lostSave() }));
vi.mock("@/lib/actions/approvals", () => ({ decideApproval: () => lostSave() }));
vi.mock("@/lib/actions/projectsFiles", () => ({ prepareProjectUpload: () => lostSave(), finalizeProjectUpload: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ storage: { from: () => ({ uploadToSignedUrl: vi.fn() }) } }) }));
vi.mock("@/lib/geolocation", () => ({ captureLocation: async () => ({ permissionStatus: "granted" }) }));
import { ConnectionStatus } from "./connection-status";
import { ReadMarkProvider, resetReadFailuresForTests } from "@/lib/pwa/fresh-read";
import { LoadError } from "@/components/workspace/states";
import { getWriteState, resetWriteStateForTests } from "@/lib/pwa/write-tracker";
import { ClockControls } from "@/app/(app)/attendance-clock/clock-controls";
import { DecisionButtons } from "@/app/(app)/approvals/decision-buttons";
import { usePrivateUpload } from "@/components/projects/delivery/media/use-private-upload";

const same = { kind: "same" } as const;
function UploadScreen() { const { busy, upload } = usePrivateUpload("p1"); return <button disabled={busy} onClick={() => void upload(new File(["%PDF-1.4"], "plan.pdf", { type: "application/pdf" }))}>Upload file</button>; }

const screens: { name: string; trigger: string; control: ReactElement; loadError: string }[] = [
  { name: "clocking", trigger: "Clock In", control: <ClockControls isClockedIn={false} currentWorkMode={null} colleagues={[]} />, loadError: "your clock status" },
  { name: "one approval", trigger: "Approve", control: <DecisionButtons approvalId="a1" />, loadError: "your approvals" },
  { name: "a private upload", trigger: "Upload file", control: <UploadScreen />, loadError: "this project's files" },
];

beforeEach(() => {
  network.mockClear(); vi.stubGlobal("fetch", network);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  refresh.mockImplementation(() => { sent.push(cookie()); });
});
afterEach(() => { cleanup(); refresh.mockReset(); sent.length = 0; vi.restoreAllMocks(); vi.unstubAllGlobals(); resetWriteStateForTests(); resetReadFailuresForTests(); });

describe.each(screens)("$name: a save lost after it was sent", (s) => {
  const ask = vi.fn();
  /** What the signed-in layout renders for one read: the number the read carried, and either the screen with its data, or the screen's own "could not load". */
  const tree = (mark: string, dataLoaded: boolean) => (
    <ReadMarkProvider value={mark}>
      <ConnectionStatus build={null} userId="u1" readMark={mark} ask={ask} />
      {dataLoaded ? s.control : <LoadError what={s.loadError} />}
    </ReadMarkProvider>
  );
  const trigger = () => screen.getByRole("button", { name: s.trigger });

  it("identity and layout succeed but the affected data read fails: no false 'now shows what is recorded', no retry, simple recheck; recovers only when the data has loaded", async () => {
    ask.mockReset(); ask.mockResolvedValue(same);
    const { rerender } = render(tree("", true));
    fireEvent.click(trigger());
    await waitFor(() => expect(getWriteState().held).toBe(true));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(trigger().hasAttribute("disabled")).toBe(true)); // the button settles back to its own label, still off
    // read 1 is applied: the layout is drawn (it echoes the read), but the screen's own data failed
    rerender(tree(sent[0]!, false));
    await waitFor(() => expect(screen.getByTestId("reconcile-notice").textContent).toMatch(/couldn’t check whether/));
    expect(getWriteState().held).toBe(true);
    expect(screen.queryByTestId("reconciled-notice")).toBeNull();
    expect(document.body.textContent).not.toMatch(/now shows what is saved|You’re clocked|clocked in\./);
    expect(document.body.textContent).toMatch(/Could not load/);
    // a simple recheck; the data loads this time and is on display
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    expect(getWriteState().held).toBe(true); // asked for, not applied
    rerender(tree(sent[1]!, true));
    await waitFor(() => expect(getWriteState().held).toBe(false));
    // The screen was replaced by its own "could not load" meanwhile, so it no longer holds the save: the page-wide notice says it, and only it does.
    expect(screen.getByTestId("reconciled-notice").textContent).toMatch(/now shows what is saved/);
    expect(document.body.textContent!.match(/couldn’t confirm/g)).toHaveLength(1);
    await waitFor(() => expect(trigger().hasAttribute("disabled")).toBe(false)); // retry is available only now
    expect(network).toHaveBeenCalledTimes(1); // one save was ever sent; nothing was re-sent or queued
  });
});

describe("the old read of a newer check (QA-3 ordering 2)", () => {
  const ask = vi.fn();
  const C = (mark: string) => <ReadMarkProvider value={mark}><ConnectionStatus build={null} userId="u1" readMark={mark} ask={ask} /></ReadMarkProvider>;
  it("loss 1 and its read, then loss 2; the result of read 1 is applied only after read 2 was asked for: hold 2 stays until its own result", async () => {
    ask.mockReset(); ask.mockResolvedValue(same);
    const { rerender } = render(C(""));
    const { markWriteFailed } = await import("@/lib/pwa/write-tracker");
    act(() => markWriteFailed(false));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    act(() => markWriteFailed(false));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2)); // WAIT for refresh 2 before delivering anything
    rerender(C(sent[0]!)); // the result of refresh 1 arrives late
    await act(async () => { await Promise.resolve(); });
    expect(getWriteState()).toMatchObject({ holdId: 2, held: true, reconciled: false });
    expect(screen.queryByTestId("reconciled-notice")).toBeNull();
    rerender(C(sent[1]!)); // its own result
    await waitFor(() => expect(getWriteState()).toMatchObject({ holdId: 2, held: false, reconciled: true }));
  });
  it("Check again during a pending read: the older read releases nothing; the read it asked for does", async () => {
    ask.mockReset(); ask.mockResolvedValue(same);
    const { rerender } = render(C(""));
    const { markWriteFailed } = await import("@/lib/pwa/write-tracker");
    act(() => markWriteFailed(false));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    expect(ask).toHaveBeenCalledTimes(2); // the handler ran and asked again
    rerender(C(sent[0]!));
    await act(async () => { await Promise.resolve(); });
    expect(getWriteState().held).toBe(true);
    rerender(C(sent[1]!));
    await waitFor(() => expect(getWriteState().held).toBe(false));
  });
  it("a read of an unrelated page or another tab (a different page id) releases nothing", async () => {
    ask.mockReset(); ask.mockResolvedValue(same);
    const { rerender } = render(C(""));
    const { markWriteFailed } = await import("@/lib/pwa/write-tracker");
    act(() => markWriteFailed(false));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    rerender(C("another-tab.99"));
    await act(async () => { await Promise.resolve(); });
    expect(getWriteState().held).toBe(true);
    rerender(C(sent[0]!));
    await waitFor(() => expect(getWriteState().held).toBe(false));
  });
});
void renderHook;
