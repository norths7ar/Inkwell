import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Button, Dialog, Expandable, Input, SegmentedChoice, Textarea } from "../components/ui";

describe("公共控件的长期交互契约", () => {
  it("单选组明确表达当前值，点击只提交所选值", () => {
    const change = vi.fn();
    render(
      <SegmentedChoice
        label="正文行高"
        value={2}
        options={[
          { value: 1.5, label: "紧凑" },
          { value: 2, label: "宽松" },
        ]}
        onChange={change}
      />,
    );
    expect(screen.getByRole("button", { name: "宽松" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "紧凑" }));
    expect(change).toHaveBeenCalledWith(1.5);
  });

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

  it("图标尺寸与危险语义可以独立组合", () => {
    render(<Button variant="ghost" size="icon" tone="danger" aria-label="删除" />);
    expect(screen.getByRole("button", { name: "删除" })).toHaveClass(
      "button-ghost",
      "button-size-icon",
      "button-tone-danger",
    );
  });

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
