import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ContentDiff } from "../components/ContentDiff";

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
