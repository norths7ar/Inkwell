import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Dialog, Input, Textarea } from "../components/ui";

describe("公共控件的长期交互契约", () => {
  it("调用方提供 id 时仍保持表单标签关联", () => {
    render(
      <>
        <Input id="title-input" label="标题" />
        <Textarea id="rules-input" label="规则" baseline="prose" />
      </>,
    );
    expect(screen.getByLabelText("标题")).toHaveAttribute("id", "title-input");
    expect(screen.getByLabelText("规则")).toHaveAttribute("id", "rules-input");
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
