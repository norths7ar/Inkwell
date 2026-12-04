import { useState } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { PendingPanel } from "../features/PendingPanel";
import { pendingSchema, type PendingChange } from "../lib/schema";

const proposal = pendingSchema.parse({
  id: "proposal",
  book_id: "book",
  session_id: null,
  run_id: null,
  target_type: "chapter",
  target_id: "chapter",
  action: "update",
  title: "雨夜",
  before_content: "旧正文",
  after_content: "新正文",
  status: "pending",
  baseline_available: true,
  revision_token: "viewed-version",
  field_changes: [{ field: "title", before: "第一章", after: "雨夜" }],
});

it("展示文档信息变化，应用所审阅的版本，并能打开目标文档", async () => {
  const user = userEvent.setup();
  const open = vi.fn();
  const changed = vi.fn();
  const fetchMock = vi.fn(async () => Response.json({ ...proposal, status: "applied" }));
  vi.stubGlobal("fetch", fetchMock);
  render(
    <PendingPanel
      changes={[proposal]}
      focusedId={proposal.id}
      beforeApply={() => true}
      onChanged={changed}
      onOpenTarget={open}
    />,
  );
  expect(screen.getByRole("table", { name: "文档信息变化" })).toHaveTextContent("第一章");
  expect(screen.getByRole("table")).toHaveTextContent("雨夜");
  await user.click(screen.getByRole("button", { name: "打开当前文档" }));
  expect(open).toHaveBeenCalledWith(proposal);
  await user.click(screen.getByRole("button", { name: "应用变更" }));
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/pending-changes/proposal/apply",
    expect.objectContaining({ body: JSON.stringify({ expected_revision: "viewed-version" }) }),
  );
  expect(changed).toHaveBeenCalledWith(expect.objectContaining({ status: "applied" }));
});

it("拒绝后即使列表为空也能撤销，重新放回时不直接应用", async () => {
  const user = userEvent.setup();
  const fetchMock = vi.fn<typeof fetch>(async (input) =>
    Response.json({
      ...proposal,
      status: String(input).endsWith("/reject") ? "rejected" : "pending",
      revision_token: String(input).endsWith("/reject") ? "rejected-version" : "reopened-version",
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  const beforeApply = vi.fn(() => true);
  function Review() {
    const [items, setItems] = useState<PendingChange[]>([proposal]);
    return (
      <PendingPanel
        changes={items}
        focusedId={null}
        beforeApply={beforeApply}
        onChanged={(item) => {
          if (item) setItems(item.status === "pending" ? [item] : []);
        }}
      />
    );
  }
  render(<Review />);
  await user.click(screen.getByRole("button", { name: "拒绝" }));
  expect(await screen.findByText("暂无待审变更")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "撤销拒绝" }));
  expect(await screen.findByRole("button", { name: "应用变更" })).toBeInTheDocument();
  expect(fetchMock).toHaveBeenLastCalledWith(
    "/api/pending-changes/proposal/reopen",
    expect.objectContaining({ body: JSON.stringify({ expected_revision: "rejected-version" }) }),
  );
  expect(beforeApply).not.toHaveBeenCalled();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("已拒绝建议仅能放回待审；保存失败不调用应用接口", async () => {
  const user = userEvent.setup();
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  const props = { focusedId: null, onChanged: vi.fn(), beforeApply: () => false };
  const view = render(<PendingPanel {...props} changes={[{ ...proposal, status: "rejected" }]} />);
  expect(screen.getByRole("button", { name: "重新放回待审" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "应用变更" })).not.toBeInTheDocument();
  view.rerender(<PendingPanel {...props} changes={[proposal]} />);
  await user.click(screen.getByRole("button", { name: "应用变更" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("本地修改尚未保存");
  expect(fetchMock).not.toHaveBeenCalled();
});

it("建议版本冲突时显示具体原因，保留原建议并允许刷新", async () => {
  const user = userEvent.setup();
  const changed = vi.fn();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ detail: "这项建议已更新，请重新查看后再操作。" }, { status: 409 }),
    ),
  );
  render(
    <PendingPanel
      changes={[proposal]}
      focusedId={null}
      beforeApply={() => true}
      onChanged={changed}
    />,
  );
  await user.click(screen.getByRole("button", { name: "应用变更" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("这项建议已更新");
  expect(screen.getByText("新正文")).toBeInTheDocument();
  expect(changed).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "刷新建议" }));
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
});
