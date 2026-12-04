import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Dialog, Expandable } from "../components/ui";

describe("公共控件的长期交互契约", () => {
  it("收起区域保留编辑值并退出交互，重新展开继续编辑", () => {
    const view = render(
      <Expandable open>
        <input aria-label="草稿" defaultValue="原值" />
      </Expandable>,
    );
    fireEvent.change(screen.getByLabelText("草稿"), { target: { value: "尚未提交" } });
    view.rerender(
      <Expandable open={false}>
        <input aria-label="草稿" defaultValue="原值" />
      </Expandable>,
    );
    expect(screen.getByLabelText("草稿").closest("[inert]")).not.toBeNull();
    view.rerender(
      <Expandable open>
        <input aria-label="草稿" defaultValue="原值" />
      </Expandable>,
    );
    expect(screen.getByRole("textbox", { name: "草稿" })).toHaveValue("尚未提交");
  });

  it("调用方关闭时清空表单，退场期间仍保留内容，结束后卸载", async () => {
    const style = document.createElement("style");
    style.textContent =
      '.dialog[data-state="open"] { animation-name: enter; } .dialog[data-state="closed"] { animation-name: exit; }';
    document.head.append(style);
    const onOpenChange = () => {};
    const view = render(
      <Dialog title="编辑资料" open onOpenChange={onOpenChange}>
        <p>待退出的表单内容</p>
      </Dialog>,
    );
    try {
      view.rerender(
        <Dialog title="编辑资料" open={false} onOpenChange={onOpenChange}>
          {null}
        </Dialog>,
      );
      expect(screen.getByText("待退出的表单内容")).toBeInTheDocument();
      const content = screen.getByText("待退出的表单内容").closest('[role="dialog"]');
      expect(content).not.toBeNull();
      const ended = new Event("animationend", { bubbles: true });
      Object.defineProperty(ended, "animationName", { value: "exit" });
      if (content) fireEvent(content, ended);
      await waitFor(() => expect(screen.queryByText("待退出的表单内容")).not.toBeInTheDocument());
    } finally {
      view.unmount();
      style.remove();
    }
  });
});
