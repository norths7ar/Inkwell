import { BookOpen, Download, Settings2 } from "lucide-react";
import { Menu, MenuItem, MenuSeparator } from "../components/ui";
import type { Book } from "../lib/schema";
import { downloadBook } from "../features/book-settings/exportBook";

export function BookMenu({
  book,
  books,
  edit,
  open,
  onError,
}: {
  book: Book;
  books: Book[];
  edit: () => void;
  open: (next: Book) => void;
  onError: (reason: unknown) => void;
}) {
  return (
    <Menu label={book.title} triggerClassName="desk-book" align="start">
      <MenuItem onSelect={edit}>
        <Settings2 size={15} />
        作品设置
      </MenuItem>
      <MenuItem onSelect={() => void downloadBook(book.id, "zip").catch(onError)}>
        <Download size={15} />
        导出作品包
      </MenuItem>
      {books.length > 1 && (
        <>
          <MenuSeparator />
          <div className="desk-switch-label">切换作品</div>
        </>
      )}
      {books
        .filter((b) => b.id !== book.id)
        .map((b) => (
          <MenuItem key={b.id} onSelect={() => open(b)}>
            {b.cover_path ? (
              <img alt="" className="desk-menu-cover" src={"/api/books/" + b.id + "/cover"} />
            ) : (
              <BookOpen size={16} />
            )}
            {b.title}
          </MenuItem>
        ))}
    </Menu>
  );
}
