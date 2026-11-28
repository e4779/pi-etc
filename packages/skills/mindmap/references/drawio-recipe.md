# Drawio programmatic recipe — quick reference

This file is self-contained for the skill.

## The pitfall

Geometry cells must be `<mxGeometry ... as="geometry"/>`. Using
`as="mxGeometry"` is well-formed XML that validates fine, but drawio does
not bind it: nodes lose geometry, render as label slivers at (0,0), and CLI
export yields a ~40x27 px crop. Check exported PNG IHDR dimensions when in
doubt.

## Generation

1. Clone styles verbatim from a file the app saved (native template). For
   mindmaps the load-bearing attributes: swimlane containerType=tree;
   nodes treeFolding=1;treeMoving=1;newEdgeStyle={...}; edges
   edgeStyle=entityRelationEdgeStyle;curved=1, no arrows.
2. Escape attribute values: &quot; for quotes inside newEdgeStyle,
   &amp; &lt; &gt; for the rest.
3. Validate with ElementTree, then export before shipping.
4. When debugging render failures, mutate a known-good file instead of
   assembling from scratch.

## drawio MCP (via mcporter: `mcporter call drawio.<tool> key=value`)

Optional — only where a drawio MCP server is configured. Check with
`mcporter list drawio`; on `Unknown MCP server 'drawio'` there is none:
author the XML directly (Generation above) and validate it with the
one-line parse in "QA loop".

- list_pages {path} -> ids/names/sizes.
- get_page {path, page: "<page NAME>"} -> page mxGraphModel text. page is
  the NAME string, not an index.
- set_page {path, page, content} -> surgical page write; drawio
  re-serializes itself, envelope stays intact.
- Pool/Lane/Note: Pool = swimlane with childLayout=stackLayout; a shape
  dropped in a lane gets parent=<lane id> — board state is the parent map.

## CLI

Optional — only where the draw.io Desktop binary is on PATH (`command -v drawio`).

- Export: drawio -x -f png -e -b 10 -s 2 -o out.png in.drawio
- Mermaid -> drawio and --layout (ELK: radialTree/horizontalTree/organic):
  need desktop build >= 31.x (29.7.9 lacks both — check --help).

## QA loop

Always — validate the XML with a one-line parse (raises on malformed XML):

```sh
python3 -c 'import sys, xml.etree.ElementTree as E; E.parse(sys.argv[1])' map.drawio
```

With a drawio MCP server: round-trip the page (set_page then get_page —
drawio re-serializes and stays the authority).

With a render path (drawio CLI, or a browser): export at -s 2 -> multimodal
critique of the PNG (overlaps, truncation, edges through nodes, balance) ->
fix coordinates -> re-export. Judge by IHDR dimensions + vision, never byte
size.