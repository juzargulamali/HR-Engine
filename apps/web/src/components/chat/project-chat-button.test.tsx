// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectChatButton } from "./project-chat-button";
afterEach(cleanup);
describe("ProjectChatButton unread count", () => {
  it("shows the number when known and nothing when it is really zero", () => {
    const { rerender } = render(<ProjectChatButton groupId="g" unread={3} />);
    expect(screen.getByRole("button").getAttribute("aria-label")).toBe("Open project chat, 3 unread");
    rerender(<ProjectChatButton groupId="g" unread={0} />);
    expect(screen.getByRole("button").getAttribute("aria-label")).toBe("Open project chat");
    expect(screen.queryByTestId("project-chat-unread-unknown")).toBeNull();
  });
  it("a failed count read is not shown as zero (PROJ-11)", () => {
    render(<ProjectChatButton groupId="g" unread={0} unreadUnknown />);
    expect(screen.getByRole("button").getAttribute("aria-label")).toMatch(/could not be loaded/);
    expect(screen.getByTestId("project-chat-unread-unknown")).toBeTruthy();
  });
});
