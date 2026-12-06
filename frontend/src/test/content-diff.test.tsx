import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ContentDiff } from "../components/ContentDiff";

const prefix = Array.from({ length: 14 }, (_, index) => `前文第${index}行\n`).join("");
const suffix = Array.from({ length: 14 }, (_, index) => `后文第${index}行\n`).join("");

it.each(["split", "unified"] as const)(
  "%s 长文保留修改附近上下文，展开后可查看省略部分",
  (mode) => {
    const { container, rerender } = render(
      <ContentDiff
        before={`${prefix}旧句\n${suffix}`}
        after={`${prefix}新句\n${suffix}`}
        mode={mode}
      />,
    );
    expect(container).toHaveTextContent("旧句");
    expect(container).toHaveTextContent("新句");
    expect(container).toHaveTextContent("前文第13行");
    expect(container).toHaveTextContent("后文第0行");
    expect(container).not.toHaveTextContent("前文第0行");
    fireEvent.click(screen.getAllByRole("button", { name: /展开 .*行未修改内容/ })[0]!);
    expect(container).toHaveTextContent("前文第0行");
    if (mode === "split") {
      expect(screen.getByLabelText("提出建议时的内容")).toHaveTextContent("前文第0行");
      expect(screen.getByLabelText("待采用版本")).toHaveTextContent("前文第0行");
    }
    fireEvent.click(screen.getAllByRole("button", { name: /收起 .*行未修改内容/ })[0]!);
    expect(container).not.toHaveTextContent("前文第0行");
    fireEvent.click(screen.getAllByRole("button", { name: /展开 .*行未修改内容/ })[0]!);
    rerender(
      <ContentDiff
        before={`${prefix}旧句\n${suffix}`}
        after={`${prefix}另一稿\n${suffix}`}
        mode={mode}
      />,
    );
    expect(container).not.toHaveTextContent("前文第0行");
    expect(container).toHaveTextContent("另一稿");
  },
);

it("未修改长文可完整展开，短文不额外折叠", () => {
  const { container, rerender } = render(
    <ContentDiff before={prefix} after={prefix} mode="unified" />,
  );
  expect(screen.getByText("正文没有变化。")).toBeInTheDocument();
  expect(container).toHaveTextContent("前文第0行");
  expect(container).toHaveTextContent("前文第13行");
  expect(container).not.toHaveTextContent("前文第7行");
  fireEvent.click(screen.getByRole("button", { name: /展开 .*行未修改内容/ }));
  for (const line of prefix.trimEnd().split("\n")) {
    expect(screen.getByLabelText("正文差异")).toHaveTextContent(line);
  }
  rerender(<ContentDiff before="短文" after="短文" mode="unified" />);
  expect(screen.getByLabelText("正文差异")).toHaveTextContent("短文");
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

it.each(["split", "unified"] as const)("%s 支持整篇新增、删除及空稿", (mode) => {
  const { container, rerender } = render(<ContentDiff before="" after="新增全文" mode={mode} />);
  expect(container.querySelector(".diff-added")).toHaveTextContent("新增全文");
  expect(container.querySelector(".diff-removed")).not.toBeInTheDocument();
  rerender(<ContentDiff before="删除全文" after="" mode={mode} />);
  expect(container.querySelector(".diff-removed")).toHaveTextContent("删除全文");
  expect(container.querySelector(".diff-added")).not.toBeInTheDocument();
  rerender(<ContentDiff before="" after="" mode={mode} />);
  expect(container).toHaveTextContent("正文没有变化。");
  expect(container).toHaveTextContent(mode === "split" ? "（空）" : "（空白）");
});

it("双栏对照保留行内改动标记", () => {
  const { container } = render(
    <ContentDiff
      before="雨落在长街上，行人带着旧伞归来。"
      after="雨落在长街上，行人带着新伞归来。"
      mode="split"
    />,
  );
  expect(container.querySelector(".diff-removed")).toHaveTextContent("旧");
  expect(container.querySelector(".diff-added")).toHaveTextContent("新");
  expect(screen.getByLabelText("提出建议时的内容").textContent).toBe(
    "雨落在长街上，行人带着旧伞归来。",
  );
  expect(screen.getByLabelText("待采用版本").textContent).toBe("雨落在长街上，行人带着新伞归来。");
});

it("双栏之间滚动两份稿件，稿件内的滚轮保持原生独立滚动", () => {
  render(<ContentDiff before={prefix} after={suffix} mode="split" />);
  const before = screen.getByLabelText("提出建议时的内容");
  const after = screen.getByLabelText("待采用版本");
  for (const column of [before, after]) {
    Object.defineProperties(column, {
      scrollHeight: { value: 400 },
      clientHeight: { value: 120 },
    });
  }
  const wheel = { bubbles: true, cancelable: true, deltaY: 24 };
  const outside = new WheelEvent("wheel", wheel);
  fireEvent(screen.getByText("正文对照"), outside);
  expect(outside.defaultPrevented).toBe(true);
  expect(before.scrollTop).toBe(24);
  expect(after.scrollTop).toBe(24);

  const inside = new WheelEvent("wheel", wheel);
  fireEvent(before, inside);
  expect(inside.defaultPrevented).toBe(false);
  expect(after.scrollTop).toBe(24);
});

it.each(["split", "unified"] as const)(
  "%s 差异计算超时仍显示两份全文并说明，不能伪装无变化",
  (mode) => {
    let clock = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => (clock += 100));
    const { container } = render(<ContentDiff before="原始全文" after="修改全文" mode={mode} />);
    expect(screen.getByRole("status")).toHaveTextContent("差异计算未完成");
    expect(container.querySelector(".diff-removed")).toHaveTextContent("原始全文");
    expect(container.querySelector(".diff-added")).toHaveTextContent("修改全文");
    expect(screen.queryByText("正文没有变化。")).not.toBeInTheDocument();
  },
);
