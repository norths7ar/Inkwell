"""Conservative three-way merge of original Markdown lines, including line endings."""

from difflib import SequenceMatcher

type Edit = tuple[int, int, tuple[str, ...]]


def _edits(base: list[str], lines: list[str]) -> set[Edit]:
    # Anchor unchanged ends first. Repeated blank lines in a long chapter
    # should not shift the changed passage or dominate the matching work.
    prefix = 0
    a, b = len(base), len(lines)
    while prefix < min(a, b) and base[prefix] == lines[prefix]:
        prefix += 1
    while min(a, b) > prefix and base[a - 1] == lines[b - 1]:
        a -= 1
        b -= 1
    lines = lines[prefix:b]
    matcher = SequenceMatcher(None, base[prefix:a], lines, autojunk=False)
    edits: set[Edit] = set()
    for tag, start, end, left, right in matcher.get_opcodes():
        if tag == "equal":
            continue
        start += prefix
        end += prefix
        if tag == "replace" and end - start == right - left:
            # Adjacent line edits may share only part of the same replacement.
            for offset, line in enumerate(lines[left:right], start):
                edits.add((offset, offset + 1, (line,)))
        else:
            edits.add((start, end, tuple(lines[left:right])))
    return edits


def merge_lines(base: str, current: str, proposed: str) -> str | None:
    merged, conflict = review_lines(base, current, proposed)
    return None if conflict else merged


def _overlap(left: Edit, right: Edit, original: list[str]) -> bool:
    first, second = sorted((left, right))
    start, end, _ = first
    other, stop, lines = second
    if end > other:
        return True
    # Two insertions, or an insertion and a competing rewrite of an empty line.
    return start == other and (other == stop or not original[other] or len(lines) != stop - other)


def review_lines(base: str, current: str, proposed: str) -> tuple[str, bool]:
    """Keep independent author edits; show the suggested side of a conflict for explicit review."""
    if proposed in (base, current):
        return current, False
    if current == base:
        return proposed, False
    if not base or not current or not proposed:
        return proposed, True
    separator = "\r\n" if "\r\n" in base else "\n"
    mixed = separator == "\r\n" and any(
        "\n" in text.replace(separator, "") for text in (base, current, proposed)
    )
    if mixed:
        separator = "\n"
    original = base.split(separator)
    own = _edits(original, current.split(separator))
    other = _edits(original, proposed.split(separator))
    # A shared rewrite can be folded into a longer replacement by SequenceMatcher.
    for start, end, block in own | other:
        if end == start + 1 and len(block) > 1 and original[start]:
            for line in (block[0], block[-1]):
                if line.strip() and block.count(line) == 1:
                    own.discard((start, end, (line,)))
                    other.discard((start, end, (line,)))
    conflict = mixed
    edits = sorted(other)
    i = 0
    for edit in sorted(own - other):
        while i < len(edits) and edits[i][1] <= edit[0] and edits[i][0] < edit[0]:
            i += 1
        if i < len(edits) and _overlap(edit, edits[i], original):
            conflict = True
        else:
            other.add(edit)
    result: list[str] = []
    cursor = 0
    for start, end, replacement in sorted(other):
        result.extend(original[cursor:start])
        result.extend(replacement)
        cursor = end
    result.extend(original[cursor:])
    return separator.join(result), conflict
