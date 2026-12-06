"""XML / binary builders for the Word features the `apply` engine doesn't
write itself.

Everything here returns a fragment (a `<w:p>` paragraph, a run sequence, a
whole part) that the caller splices into the package. Nothing touches the
filesystem or the package — that keeps the builders testable and lets
`extend.py` compose them.

Grouped by where the result goes:

  * paragraph / run fragments  -> document.xml, headerN.xml, footerN.xml
  * sectPr children            -> the trailing `<w:sectPr>` or a break
  * whole parts                -> footnotes.xml, endnotes.xml, chart1.xml,
                                  embeddings/oleObject1.bin, customXml/item1.xml

Element orders come from `_common` (SECTPR_ORDER / PPR_ORDER) because a
sectPr with misordered children makes Word show a repair prompt.
"""

from __future__ import annotations

import math
import os
import re
import struct
import zipfile

from _common import NS, esc

CM = 360000          # EMU per centimetre
PT = 12700           # EMU per point
TWIP_CM = 567        # twips per centimetre

_IDS = [900]


def next_id() -> int:
    _IDS[0] += 1
    return _IDS[0]


# --------------------------------------------------------------------------
# Fields
# --------------------------------------------------------------------------

def field_runs(instruction: str, placeholder: str = "", rpr: str = "") -> str:
    """A complete field as a run sequence.

    `instruction` is the raw field code without the outer braces, e.g.
    `DATE \\@ "yyyy年M月d日"`. `placeholder` is the cached result Word shows
    before the field is updated (and after, if the field is never updated).
    """
    rpr_xml = "<w:rPr>%s</w:rPr>" % rpr if rpr else ""
    return (
        '<w:r>%s<w:fldChar w:fldCharType="begin"/></w:r>'
        '<w:r><w:instrText xml:space="preserve"> %s </w:instrText></w:r>'
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
        '<w:r><w:t xml:space="preserve">%s</w:t></w:r>'
        '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
    ) % (rpr_xml, instruction, esc(placeholder))


def simple_field(instruction: str, placeholder: str = "") -> str:
    """A field written in the single-run `<w:fldSimple>` form. Use for
    fields whose result is a plain string (PAGE, REF, SEQ, DOCPROPERTY)."""
    return '<w:fldSimple w:instr=" %s ">%s</w:fldSimple>' % (
        esc(instruction),
        '<w:r><w:t xml:space="preserve">%s</w:t></w:r>' % esc(placeholder) if placeholder else "",
    )


def toc_field(levels: str = "1-3", use_outline_levels: bool = True,
              hyperlinks: bool = True, hide_tab_leader: bool = True) -> str:
    """Table-of-contents field.

    The field is generated empty — Word fills it on update (Ctrl+A → F9, or
    automatically because the engine sets `w:updateFields`). An empty
    result here is correct: the data only exists in Word's own layout pass.
    """
    switches = "\\o \"%s\"" % levels if use_outline_levels else "\\t \"%s\"" % levels
    if hyperlinks:
        switches += " \\h"
    if hide_tab_leader:
        switches += " \\z"
    return field_runs("TOC %s" % switches, "（请在此处右键更新域以生成目录）")


def toc_of_field(caption_identifier: str, label: str = "图") -> str:
    """A list-of-figures / list-of-tables field (`TOC \\c "<identifier>"`)."""
    return field_runs(
        'TOC \\h \\z \\c "%s"' % caption_identifier,
        "（右键更新域以生成%s目录）" % label,
    )


def index_field(columns: int = 1) -> str:
    """Alphabetical index field. Pair with `index_entry()` markers."""
    return field_runs("INDEX \\c \"%d\"" % columns if columns else "INDEX",
                      "（右键更新域以生成索引）")


def index_entry(term: str) -> str:
    """A hidden `XE` marker paragraph carrying one index term."""
    return (
        '<w:p><w:pPr><w:rPr><w:vanish/></w:rPr></w:pPr>'
        '<w:r><w:rPr><w:vanish/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r>'
        '<w:r><w:rPr><w:vanish/></w:rPr><w:instrText xml:space="preserve"> XE "%s" </w:instrText></w:r>'
        '<w:r><w:rPr><w:vanish/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>'
        '</w:p>'
    ) % esc(term)


def page_number_field(fmt: str = "PAGE") -> str:
    """PAGE / NUMPAGES / SECTIONPAGES field as inline runs."""
    return field_runs("%s" % fmt, "1")


# --------------------------------------------------------------------------
# Section properties
# --------------------------------------------------------------------------

def pg_num_type(fmt: str, start: int) -> str:
    return '<w:pgNumType w:fmt="%s" w:start="%d"/>' % (fmt, start)


def cols(num: int, space: int = 425, separator: bool = False) -> str:
    sep = ' w:sep="1"' if separator else ""
    return '<w:cols w:num="%d" w:space="%d"%s/>' % (num, space, sep)


def text_direction(value: str = "tbRl") -> str:
    """`tbRl` = vertical CJK (top-to-bottom, right-to-left columns)."""
    return '<w:textDirection w:val="%s"/>' % value


def pg_borders(val: str = "single", sz: int = 12, space: int = 24,
               color: str = "4472C4", offset_from: str = "page") -> str:
    sides = "".join(
        '<w:%s w:val="%s" w:sz="%d" w:space="%d" w:color="%s"/>' % (side, val, sz, space, color)
        for side in ("top", "left", "bottom", "right")
    )
    return '<w:pgBorders w:offsetFrom="%s">%s</w:pgBorders>' % (offset_from, sides)


def section_properties(kind: str = "nextPage", pg_sz=None, pg_mar=None,
                       pg_num=None, columns=None, direction=None,
                       valign=None, title_pg=False, doc_grid=True) -> str:
    """Assemble a `<w:sectPr>`.

    `pg_sz` / `pg_mar` are dicts of attribute name -> value (`w:w`, `w:h`,
    `w:orient` / `w:top`, `w:right`, `w:bottom`, `w:left`, `w:gutter`).
    `pg_num` is `(format, start)`; `columns` is `(num, space, separator)`.
    `valign` sets section vertical alignment (`"center"` for cover pages);
    `title_pg` writes `<w:titlePg/>` (first-page-different header/footer —
    with no first-page headerReference declared, Word renders the first
    page header/footer empty, which is exactly what a cover wants).

    Child order follows CT_SectPr: type, pgSz, pgMar, pgNumType, cols,
    vAlign, titlePg, textDirection, docGrid.
    """
    parts = []
    if kind:
        parts.append('<w:type w:val="%s"/>' % kind)
    if pg_sz:
        parts.append("<w:pgSz %s/>" % " ".join('w:%s="%s"' % (k, v) for k, v in pg_sz.items()))
    if pg_mar:
        parts.append("<w:pgMar %s/>" % " ".join('w:%s="%s"' % (k, v) for k, v in pg_mar.items()))
    if pg_num:
        parts.append(pg_num_type(pg_num[0], pg_num[1]))
    if columns:
        parts.append(cols(columns[0], columns[1], columns[2]))
    if valign:
        parts.append('<w:vAlign w:val="%s"/>' % valign)
    if title_pg:
        parts.append("<w:titlePg/>")
    if direction:
        parts.append(text_direction(direction))
    if doc_grid:
        parts.append('<w:docGrid w:linePitch="312"/>')
    return "<w:sectPr>%s</w:sectPr>" % "".join(parts)


# --------------------------------------------------------------------------
# Page-level decoration in settings.xml
# --------------------------------------------------------------------------

def background_shape(fill: str = "F5F7FA") -> str:
    """`<w:background>` element for settings.xml (serialised into
    document.xml as the first child of `<w:document>`)."""
    return ('<w:background w:color="%s"><w:drawing><wp:anchor behindDoc="1" '
            'relativeHeight="0" allowOverlap="1" layoutInCell="1">'
            '<wp:simplePos x="0" y="0"/>'
            '<wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH>'
            '<wp:positionV relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionV>'
            '<wp:extent cx="%d" cy="%d"/><wp:docPr id="%d" name="Background"/>'
            '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingShape">'
            '<wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/>'
            '<a:ext cx="%d" cy="%d"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'
            '<a:solidFill><a:srgbClr val="%s"/></a:solidFill><a:ln><a:noFill/></a:ln></wps:spPr>'
            '<wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:background>'
            ) % (fill, 12240 * 635, 15840 * 635, next_id(), 12240 * 635, 15840 * 635, fill)


# --------------------------------------------------------------------------
# Watermark
# --------------------------------------------------------------------------

def watermark_paragraph(text: str = "内部资料", color: str = "C8C8C8",
                        font: str = "宋体", rotation: int = 315,
                        size_pt: float = 1.0, opacity: str = ".5") -> str:
    """A Word-style diagonal text watermark (VML `v:shape` inside `w:pict`).

    Rectangles inherited from the PowerPlus watermark Word itself writes,
    parameterised. `size_pt` stays tiny on purpose — VML `textpath`
    stretches the glyphs to the shape, so the nominal size barely matters.
    """
    return (
        '<w:p><w:pPr><w:pStyle w:val="Header"/><w:jc w:val="center"/></w:pPr>'
        '<w:r><w:rPr><w:noProof/></w:rPr><w:pict>'
        '<v:shapetype id="_x0000_t136" coordsize="21600,21600" o:spt="136" adj="10800" '
        'path="m@7,l@8,m@5,21600l@6,21600e">'
        '<v:formulas><v:f eqn="sum #0 0 10800"/><v:f eqn="prod #0 2 1"/><v:f eqn="sum 21600 0 @1"/>'
        '<v:f eqn="sum 0 0 @2"/><v:f eqn="sum 21600 0 @3"/><v:f eqn="if @0 @3 0"/>'
        '<v:f eqn="if @0 21600 @1"/><v:f eqn="if @0 0 @2"/><v:f eqn="if @0 @4 21600"/>'
        '<v:f eqn="mid @5 @6"/><v:f eqn="mid @8 @5"/><v:f eqn="mid @7 @8"/>'
        '<v:f eqn="mid @6 @7"/><v:f eqn="sum @6 0 @5"/></v:formulas>'
        '<v:path textpathok="t" o:connecttype="custom" '
        'o:connectlocs="@9,0;@10,10800;@11,21600;@12,10800" o:connectangles="270,180,90,0"/>'
        '<v:textpath on="t" fitshape="t"/></v:shapetype>'
        '<v:shape id="PowerPlusWaterMarkObject%d" o:spid="_x0000_s%d" type="#_x0000_t136" '
        'style="position:absolute;margin-left:0;margin-top:0;width:414.05pt;height:103.5pt;'
        'rotation:%d;z-index:-251658752;mso-position-horizontal:center;'
        'mso-position-horizontal-relative:margin;mso-position-vertical:center;'
        'mso-position-vertical-relative:margin" o:allowincell="f" '
        'fillcolor="#%s" stroked="f">'
        '<v:fill opacity="%s"/>'
        '<v:textpath style="font-family:&quot;%s&quot;;font-size:%.1fpt" string="%s"/>'
        '</v:shape></w:pict></w:r></w:p>'
    ) % (next_id(), next_id(), rotation, color, opacity, font, size_pt, esc(text))


# --------------------------------------------------------------------------
# Notes
# --------------------------------------------------------------------------

FOOTNOTES_CT = "application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"
ENDNOTES_CT = "application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml"
FOOTNOTES_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes"
ENDNOTES_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes"


def note_part(root_tag: str = "w:footnotes", separator_text: str = "",
              continuation_text: str = "") -> str:
    """Skeleton for a notes part.

    Word requires ids -1 (separator) and 0 (continuationSeparator) to exist
    before any real note; a part with only real notes renders but shows an
    odd separator line.
    """
    children = ""
    if separator_text:
        children += ('<w:%s w:type="separator" w:id="-1"><w:p><w:pPr><w:spacing w:after="0" '
                     'w:line="240" w:lineRule="auto"/></w:pPr><w:r>'
                     '<w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol"/></w:rPr>'
                     '<w:%s/>'
                     '</w:r></w:p></w:%s>'
                     % ("footnote" if root_tag == "w:footnotes" else "endnote",
                        "separator" if root_tag == "w:footnotes" else "separator",
                        "footnote" if root_tag == "w:footnotes" else "endnote"))
    if continuation_text:
        children += ('<w:%s w:type="continuationSeparator" w:id="0"><w:p><w:pPr>'
                     '<w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r>'
                     '<w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol"/></w:rPr>'
                     '<w:%s/></w:r></w:p></w:%s>'
                     % ("footnote" if root_tag == "w:footnotes" else "endnote",
                        "continuationSeparator", "footnote" if root_tag == "w:footnotes" else "endnote"))
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<%s xmlns:w="%s" xmlns:r="%s" xmlns:v="%s" xmlns:o="%s" xmlns:mc="%s" '
            'xmlns:w14="%s" xmlns:w15="%s" xmlns:wps="%s" xmlns:wp14="%s" '
            'mc:Ignorable="w14 w15 wp14">%s</%s>'
            % (root_tag, NS["w"], NS["r"], NS["v"], NS["o"], NS["mc"], NS["w14"],
               NS["w15"], NS["wps"], NS["wp14"], children, root_tag))


def note_entry(kind: str, note_id: int, text: str) -> str:
    """One `<w:footnote>` / `<w:endnote>` body."""
    tag = "footnote" if kind == "footnote" else "endnote"
    ref = "footnoteRef" if kind == "footnote" else "endnoteRef"
    return (
        '<w:%s w:id="%d"><w:p><w:pPr><w:pStyle w:val="%s"/>'
        '<w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>'
        '<w:r><w:rPr><w:rStyle w:val="%s"/></w:rPr><w:%s/></w:r>'
        '<w:r><w:t xml:space="preserve"> %s</w:t></w:r></w:p></w:%s>'
    ) % (tag, note_id, "FootnoteText" if kind == "footnote" else "EndnoteText",
         "FootnoteReference" if kind == "footnote" else "EndnoteReference",
         ref, esc(text), tag)


def note_reference_run(kind: str, note_id: int) -> str:
    """The in-body reference mark that points at a note."""
    ref = "footnoteReference" if kind == "footnote" else "endnoteReference"
    style = "FootnoteReference" if kind == "footnote" else "EndnoteReference"
    return ('<w:r><w:rPr><w:rStyle w:val="%s"/><w:vertAlign w:val="%s"/></w:rPr>'
            '<w:%s w:id="%d"/></w:r>' % (style, "superscript", ref, note_id))


# --------------------------------------------------------------------------
# Drawings
# --------------------------------------------------------------------------

_URI_BY_FRAGMENT = [
    ("<wpc:wpc", "http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas"),
    ("<wpg:wgp", "http://schemas.microsoft.com/office/word/2010/wordprocessingGroup"),
    ("<pic:pic", "http://schemas.openxmlformats.org/drawingml/2006/picture"),
    ("<c:chart", "http://schemas.openxmlformats.org/drawingml/2006/chart"),
]


def graphic_data_uri(fragment: str) -> str:
    for needle, uri in _URI_BY_FRAGMENT:
        if needle in fragment:
            return uri
    return "http://schemas.microsoft.com/office/word/2010/wordprocessingShape"


def wrap_inline(fragment: str, cx_cm: float, cy_cm: float, name: str,
                centered: bool = True, position: int = None) -> str:
    """Wrap a `wps` / `wpc` / `pic` fragment as an inline drawing in a
    paragraph.

    `position` is `w:position` in half-points: a negative value lowers the
    drawing relative to the line baseline. An inline canvas sits *on* the
    baseline, while text ink straddles it, so without this correction the
    visible bar reads ~1 pt high inside a vertically centred cell.
    """
    cx, cy = int(cx_cm * CM), int(cy_cm * CM)
    jc = '<w:pPr><w:jc w:val="center"/></w:pPr>' if centered else ""
    rpr = ('<w:rPr><w:position w:val="%d"/></w:rPr>' % position
           if position is not None else "")
    return (
        '<w:p>%s<w:r>%s<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">'
        '<wp:extent cx="%d" cy="%d"/><wp:effectExtent l="0" t="0" r="0" b="0"/>'
        '<wp:docPr id="%d" name="%s"/><wp:cNvGraphicFramePr/>'
        '<a:graphic><a:graphicData uri="%s">%s</a:graphicData></a:graphic>'
        '</wp:inline></w:drawing></w:r></w:p>'
    ) % (jc, rpr, cx, cy, next_id(), esc(name), graphic_data_uri(fragment), fragment)


def textbox_paragraphs(text: str, size: int = 18, color: str = "1F3A5F",
                       bold: bool = False, font: str = "微软雅黑") -> str:
    """Paragraphs for use inside a shape's `w:txbxContent`."""
    return (
        '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr>'
        '<w:rFonts w:ascii="%s" w:hAnsi="%s" w:eastAsia="%s"/>%s'
        '<w:color w:val="%s"/><w:sz w:val="%d"/><w:szCs w:val="%d"/>'
        '</w:rPr><w:t>%s</w:t></w:r></w:p>'
    ) % (font, font, font, "<w:b/>" if bold else "", color, size, size, esc(text))


def shape(preset: str = "roundRect", cx_cm: float = 3.4, cy_cm: float = 1.6,
          text: str = "", fill: str = "E8F0FE", line: str = "4A6FA5",
          line_width: int = 12700, inner_inset: int = 45720,
          text_warp: str = None, offset_cm=(0.0, 0.0),
          paragraphs: str = None, anchor: str = "ctr",
          body_insets=None) -> str:
    """A DrawingML preset-geometry shape whose text stays editable.

    `text_warp` adds `<a:prstTxWarp>` — the WordArt deformations
    (`textWave1`, `textArchUp`, `textInflate`…). Same element tree as a
    plain shape, so it remains selectable and re-typable in Word.

    `offset_cm` positions the shape inside a canvas / group coordinate
    space (absolute `a:off`). `paragraphs` replaces the single-text
    paragraph template with pre-built `<w:p>` runs; `body_insets` is
    `(l, t, r, b)` in EMU (defaults to 45720 = 0.36 mm ≈ 0.05")."""
    cx, cy = int(cx_cm * CM), int(cy_cm * CM)
    ox, oy = int(offset_cm[0] * CM), int(offset_cm[1] * CM)
    warp = ("" if not text_warp else
            '<a:prstTxWarp prst="%s"><a:avLst/></a:prstTxWarp>' % text_warp)
    if body_insets is None:
        body_insets = (inner_inset, 45720, inner_inset, 45720)
    l_ins, t_ins, r_ins, b_ins = [int(v) for v in body_insets]
    inner = paragraphs if paragraphs is not None else textbox_paragraphs(text)
    return (
        '<wps:wsp><wps:cNvSpPr/>'
        '<wps:spPr><a:xfrm><a:off x="%d" y="%d"/><a:ext cx="%d" cy="%d"/></a:xfrm>'
        '<a:prstGeom prst="%s"><a:avLst/></a:prstGeom>'
        '<a:solidFill><a:srgbClr val="%s"/></a:solidFill>'
        '<a:ln w="%d"><a:solidFill><a:srgbClr val="%s"/></a:solidFill></a:ln>'
        '</wps:spPr>'
        '<wps:txbx><w:txbxContent>%s</w:txbxContent></wps:txbx>'
        '<wps:bodyPr rot="0" wrap="square" lIns="%d" tIns="%d" rIns="%d" '
        'bIns="%d" anchor="%s" anchorCtr="0">%s<a:noAutofit/></wps:bodyPr>'
        '</wps:wsp>'
    ) % (ox, oy, cx, cy, preset, fill, line_width, line,
         inner, l_ins, t_ins, r_ins, b_ins, anchor, warp)


def text_box(paragraphs_xml: str, cx_cm: float = 5.0, cy_cm: float = 2.0,
             fill: str = None, line: str = None, line_width: int = 12700,
             body_insets=(91440, 45720, 91440, 45720), anchor: str = "t",
             wrap: str = "square", offset_cm=(0.0, 0.0),
             rot_deg: float = 0.0) -> str:
    """A real Word text box — `wps:cNvSpPr txBox="1"` + `w:txbxContent`.

    Unlike a filled shape, a text box carries no default fill/outline
    (pass `fill` / `line` to add them) and defaults to top-anchored,
    auto-wrapping text with 0.1" side insets. `paragraphs_xml` is the
    pre-built `<w:p>` sequence (see `rich_paragraphs`)."""
    cx, cy = int(cx_cm * CM), int(cy_cm * CM)
    ox, oy = int(offset_cm[0] * CM), int(offset_cm[1] * CM)
    l_ins, t_ins, r_ins, b_ins = [int(v) for v in body_insets]
    fill_xml = ('<a:solidFill><a:srgbClr val="%s"/></a:solidFill>' % fill
                if fill else "<a:noFill/>")
    line_xml = ('<a:ln w="%d"><a:solidFill><a:srgbClr val="%s"/></a:solidFill></a:ln>'
                % (line_width, line) if line else "<a:ln><a:noFill/></a:ln>")
    rot = (' rot="%d"' % int(rot_deg * 60000)) if rot_deg else ""
    return (
        '<wps:wsp><wps:cNvSpPr txBox="1"/>'
        '<wps:spPr><a:xfrm><a:off x="%d" y="%d"/><a:ext cx="%d" cy="%d"/></a:xfrm>'
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>%s%s</wps:spPr>'
        '<wps:txbx><w:txbxContent>%s</w:txbxContent></wps:txbx>'
        '<wps:bodyPr rot="0"%s wrap="%s" lIns="%d" tIns="%d" rIns="%d" bIns="%d" '
        'anchor="%s" anchorCtr="0"><a:noAutofit/></wps:bodyPr>'
        '</wps:wsp>'
    ) % (ox, oy, cx, cy, fill_xml, line_xml, paragraphs_xml, rot, wrap,
         l_ins, t_ins, r_ins, b_ins, anchor)


def rich_paragraphs(items) -> str:
    """Build `<w:p>` runs for a text box / shape body.

    `items` is a list of dicts:
      { text, size?, bold?, italic?, color?, font?, align? }
    `size` is half-points (21 = 10.5pt), `align` ∈ left|center|right|both.
    A plain string is accepted as shorthand for `{text: ...}`."""
    out = []
    for it in items:
        if isinstance(it, str):
            it = {"text": it}
        align = it.get("align", "left")
        size = int(it.get("size", 21))
        font = it.get("font", "微软雅黑")
        color = it.get("color", "000000")
        rpr = ('<w:rPr><w:rFonts w:ascii="%s" w:hAnsi="%s" w:eastAsia="%s"/>'
               '%s%s<w:color w:val="%s"/><w:sz w:val="%d"/><w:szCs w:val="%d"/>'
               '</w:rPr>' % (font, font, font,
                             "<w:b/>" if it.get("bold") else "",
                             "<w:i/>" if it.get("italic") else "",
                             color, size, size))
        out.append('<w:p><w:pPr><w:jc w:val="%s"/></w:pPr><w:r>%s'
                   '<w:t xml:space="preserve">%s</w:t></w:r></w:p>'
                   % (align, rpr, esc(str(it.get("text", "")))))
    return "".join(out)


def connector(cx_cm: float, cy_cm: float, flip_vertical: bool = False,
              arrow: bool = True, color: str = "4A6FA5", width: int = 19050,
              offset_cm=(0.0, 0.0), flip_horizontal: bool = False) -> str:
    cx, cy = int(cx_cm * CM), int(cy_cm * CM)
    ox, oy = int(offset_cm[0] * CM), int(offset_cm[1] * CM)
    flips = (' flipH="1"' if flip_horizontal else "") + \
            (' flipV="1"' if flip_vertical else "")
    tail = '<a:tailEnd type="triangle" w="med" len="med"/>' if arrow else ""
    return (
        '<wps:wsp><wps:cNvCnPr/>'
        '<wps:spPr><a:xfrm%s><a:off x="%d" y="%d"/><a:ext cx="%d" cy="%d"/></a:xfrm>'
        '<a:prstGeom prst="straightConnector1"><a:avLst/></a:prstGeom>'
        '<a:ln w="%d"><a:solidFill><a:srgbClr val="%s"/></a:solidFill>%s</a:ln>'
        '</wps:spPr><wps:bodyPr/></wps:wsp>'
    ) % (flips, ox, oy, cx, cy, width, color, tail)


def line_between(x1_cm: float, y1_cm: float, x2_cm: float, y2_cm: float,
                 color: str = "4A6FA5", arrow: bool = True,
                 width: int = 19050) -> str:
    """A straight connector from (x1,y1) to (x2,y2) — arbitrary direction
    via `flipH` / `flipV` (the shape's bare geometry is always drawn from
    its top-left corner before flipping)."""
    return connector(abs(x2_cm - x1_cm), abs(y2_cm - y1_cm),
                     flip_vertical=y2_cm < y1_cm,
                     flip_horizontal=x2_cm < x1_cm,
                     arrow=arrow, color=color, width=width,
                     offset_cm=(min(x1_cm, x2_cm), min(y1_cm, y2_cm)))


def smart_art(kind: str, nodes, width_cm: float = 12.0, height_cm: float = None,
              fill: str = "DCE9F9", line: str = "4A6FA5",
              text_color: str = "1F3A5F", font: str = "微软雅黑",
              size: int = 18, arrow: bool = True, name: str = None) -> str:
    """Layout a SmartArt-equivalent diagram as a `wpc` canvas of vector
    shapes + connectors.

    Semantics (`kind`):
      * `process`   — left-to-right chain of rounded boxes with arrows
      * `list`      — vertical stack with a connecting spine
      * `cycle`     — nodes on a circle, adjacent nodes linked
      * `hierarchy` — one root on top, children evenly spread below

    Every node keeps editable text, so the result behaves like a real
    SmartArt for editing purposes; it is *not* a `dgm` SmartArt object
    (see references/extend.md for why that is not attempted).
    """
    labels = [n if isinstance(n, str) else str(n.get("text", ""))
              for n in nodes]
    n = len(labels)
    if n == 0:
        raise ValueError("smart_art needs at least one node")
    kind = (kind or "process").lower()
    if kind not in ("process", "list", "cycle", "hierarchy"):
        raise ValueError("smart_art kind must be process / list / cycle / "
                         "hierarchy (got %r)" % kind)

    def box(x, y, w, h, text, preset="roundRect"):
        body = rich_paragraphs([{"text": text, "size": size, "color": text_color,
                                 "font": font, "align": "center"}])
        return shape(preset, w, h, fill=fill, line=line,
                     offset_cm=(x, y), paragraphs=body)

    W = float(width_cm)
    gap = 0.5
    children = []

    if kind == "process":
        h = float(height_cm) if height_cm else 1.6
        H = h
        w = (W - gap * (n - 1)) / n
        y = (H - h) / 2.0
        for i, label in enumerate(labels):
            x = i * (w + gap)
            children.append(box(x, y, w, h, label))
            if i < n - 1 and arrow:
                children.append(line_between(x + w + 0.06, H / 2.0,
                                             x + w + gap - 0.06, H / 2.0))

    elif kind == "list":
        h, v_gap = 0.95, 0.35
        H = float(height_cm) if height_cm else (n * h + (n - 1) * v_gap)
        spine_x = 0.34
        for i, label in enumerate(labels):
            y = i * (h + v_gap)
            children.append(box(spine_x, y, W - spine_x, h, label,
                                preset="roundRect"))
            if i < n - 1 and arrow:
                children.append(line_between(spine_x + 0.34, y + h,
                                             spine_x + 0.34,
                                             y + h + v_gap, arrow=False))

    elif kind == "cycle":
        H = float(height_cm) if height_cm else min(W, 6.2)
        d = min(W, H) / 2.55
        R = (min(W, H) - d) / 2.0
        centers = []
        for i in range(n):
            ang = -math.pi / 2 + 2 * math.pi * i / n
            cx = W / 2.0 + R * math.cos(ang) - d / 2.0
            cy = H / 2.0 + R * math.sin(ang) - d / 2.0
            centers.append((cx + d / 2.0, cy + d / 2.0))
            children.append(box(cx, cy, d, d, labels[i], preset="ellipse"))
        if arrow:
            for i in range(n):
                x1, y1 = centers[i]
                x2, y2 = centers[(i + 1) % n]
                if (i + 1) % n == 0 and n > 2:
                    break  # closing segment would cut across the circle
                children.append(line_between(x1, y1, x2, y2))

    else:  # hierarchy
        H = float(height_cm) if height_cm else 2.9
        h = 0.95
        root_w = min(W * 0.5, 3.6)
        children.append(box((W - root_w) / 2.0, 0.0, root_w, h, labels[0]))
        kids = labels[1:]
        if kids:
            kw = (W - gap * (len(kids) - 1)) / len(kids)
            bus_y = h + (H - 2 * h) / 2.0
            top_bus = h + 0.12
            bot_bus = H - h - 0.12
            bus_y = min(max(bus_y, top_bus), bot_bus) if bot_bus > top_bus else H / 2.0
            for i, label in enumerate(kids):
                x = i * (kw + gap)
                children.append(box(x, H - h, kw, h, label))
                cx_kid = x + kw / 2.0
                children.append(line_between(cx_kid, bus_y, cx_kid, H - h,
                                             arrow=False))
            children.append(line_between(W / 2.0, h, W / 2.0, bus_y,
                                         arrow=False))
            children.append(line_between(kw / 2.0, bus_y,
                                         W - kw / 2.0, bus_y, arrow=False))

    return canvas(children, W, H, name=name or ("SmartArt · %s" % kind)), W, H


def canvas(inner_shapes, cx_cm: float = 8.0, cy_cm: float = 3.0,
           name: str = "绘图画布") -> str:
    """A `wpc:wpc` canvas. Children live in the canvas coordinate space
    (chOff / chExt), so they move as a group — position each child with
    its own `offset_cm`."""
    inner = "".join(inner_shapes)
    cx, cy = int(cx_cm * CM), int(cy_cm * CM)
    return (
        '<wpc:wpc><wpc:cNvPr id="%d" name="%s"/><wpc:cNvGrpSpPr/><wpc:grpSpPr>'
        '<a:xfrm><a:off x="0" y="0"/><a:ext cx="%d" cy="%d"/>'
        '<a:chOff x="0" y="0"/><a:chExt cx="%d" cy="%d"/></a:xfrm>'
        '</wpc:grpSpPr>%s</wpc:wpc>'
    ) % (next_id(), esc(name), cx, cy, cx, cy, inner)


# --------------------------------------------------------------------------
# In-cell data bars — the "比例" column in survey reports
# --------------------------------------------------------------------------

#: Mandatory geometry for questionnaire-style data-bar tables. Calibrated
#: pixel-by-pixel against a WPS reference screenshot (1503x570): grid
#: x=67..1394 (1327 px), y=23..513 (490 px), 8 rows, column edges
#: 67 / 730 / 916 / 1394. With a 15.60 cm table that is 85.06 px/cm, so
#: 7.80 / 2.18 / 5.62 cm -> 663.5 / 185.4 / 478.1 px (error <= 0.6 px),
#: 408 twips -> 61.20 px/row vs 61.25 px measured (error 0.05 px),
#: 108 twips margins -> 16.2 px vs ~17 px measured text inset.
#: Every builder and both ops must read these values from here; a second
#: literal 408 / 3.93 anywhere else is a bug.
DATABAR_LAYOUT = {
    "widths_cm": (7.80, 2.18, 5.62),
    "row_height_twips": 408,
    "margin_lr_twips": 108,
    "margin_tb_twips": 0,
    "bar_width_cm": 3.93,
    "bar_height_cm": 0.34,
    "size": 21,
    "span_size_delta": 2,
    # An inline canvas sits on the baseline; text ink straddles it. WPS PDF
    # calibration: bar centre -1.02 pt vs row centre, text centre -0.06 pt.
    # w:position in half-points, -2 = lower the drawing by 1.00 pt, which
    # brings the bar to -0.02 pt without changing row height or text.
    "bar_run_position": -2,
    "line": 240,
    "line_rule": "auto",
    "spacing_before": 0,
    "spacing_after": 0,
    "valign": "center",
    "border_sz": 4,
    "fill": "29A4FA",
    "track": "E3E4E6",
    "header_shade": "F5F5F5",
    "border_color": "E0E0E0",
    "caption_after": 120,
}


def databar_widths(ncol: int):
    """Standard column widths for `ncol` columns (cm), from one source.

    The label column and the bar column keep the calibrated widths; any
    intermediate count columns share the calibrated 2.18 cm interval.
    """
    L = DATABAR_LAYOUT
    if ncol == 2:
        return [7.8, 7.8]
    base = L["widths_cm"]
    return [base[0]] + [base[1] / (ncol - 2)] * (ncol - 2) + [base[2]]


def databar_ppr(align: str = "left", *, after: int = None) -> str:
    """The one paragraph-properties fragment used by every cell of the table.

    Zero before/after spacing and a fixed single line are what make
    `vAlign=center` land on the row's true centre: inherited document
    spacing otherwise shifts text by a few points even inside a `center`
    cell, which reads as "not vertically centred".
    """
    L = DATABAR_LAYOUT
    return ('<w:pPr><w:spacing w:before="%d" w:after="%d" w:line="%d" '
            'w:lineRule="%s"/><w:jc w:val="%s"/></w:pPr>'
            % (L["spacing_before"],
               L["spacing_after"] if after is None else after,
               L["line"], L["line_rule"], align))


def data_bar_shape(x: float, y: float, w: float, h: float, color: str,
                   preset: str = "rect", adj: int = None) -> str:
    """A fill-only `wps:wsp` for use inside a canvas.

    No text box and no outline: the bar is a plain, selectable, re-colourable
    shape. `adj=50000` on `roundRect` pushes the corner radius to half the
    short side, which is what makes a thin bar read as a capsule rather than
    a rectangle with slightly softened corners.
    """
    gd = ('<a:avLst><a:gd name="adj" fmla="val %d"/></a:avLst>' % adj
          if adj is not None else "<a:avLst/>")
    return (
        '<wps:wsp><wps:cNvSpPr/><wps:spPr>'
        '<a:xfrm><a:off x="%d" y="%d"/><a:ext cx="%d" cy="%d"/></a:xfrm>'
        '<a:prstGeom prst="%s">%s</a:prstGeom>'
        '<a:solidFill><a:srgbClr val="%s"/></a:solidFill>'
        '<a:ln><a:noFill/></a:ln></wps:spPr>'
        '<wps:bodyPr rot="0" wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" '
        'anchor="ctr"><a:noAutofit/></wps:bodyPr></wps:wsp>'
    ) % (int(x * CM), int(y * CM), max(1, int(w * CM)), max(1, int(h * CM)),
         preset, gd, str(color).lstrip("#"))


def data_bar_run(frac: float, width_cm: float = None, height_cm: float = None,
                 fill: str = None, track: str = None,
                 name: str = "数据条") -> str:
    """One `<w:r>` holding an inline canvas with a capsule track + blue fill.

    `frac` is the fraction of the *full track* (0–1), not the fraction of the
    largest value in the column: a 9.77% row fills 9.77% of the track, which
    is how Excel / WPS data bars are read. The fill is built from a left
    circle plus a rectangle (plus a right circle when it reaches the end), so
    its right edge stays square where it meets the track — a plain roundRect
    would expose a rounded cap in the middle of the bar.
    """
    frac = max(0.0, min(1.0, float(frac)))
    L = DATABAR_LAYOUT
    w = float(L["bar_width_cm"] if width_cm is None else width_cm)
    h = float(L["bar_height_cm"] if height_cm is None else height_cm)
    fill = L["fill"] if fill is None else fill
    track = L["track"] if track is None else track
    inner = [data_bar_shape(0, 0, w, h, track, "roundRect", adj=50000)]
    bw = w * frac
    if bw > 0:
        cap_w = min(h, bw)
        inner.append(data_bar_shape(0, 0, cap_w, h, fill, "ellipse"))
        if bw > h:
            inner.append(data_bar_shape(h / 2.0, 0, bw - h / 2.0, h, fill))
        if frac > 0.995:
            inner.append(data_bar_shape(w - h, 0, h, h, fill, "ellipse"))
    frag = canvas(inner, w, h, name=name)
    p = wrap_inline(frag, w, h, name, centered=False,
                    position=L["bar_run_position"])
    return p[p.find("<w:r>"):p.rfind("</w:r>") + len("</w:r>")]


def data_bar_paragraph(frac: float, label: str = "", width_cm: float = None,
                       height_cm: float = None, fill: str = None,
                       track: str = None, size: int = None,
                       font: str = "Times New Roman", align: str = "left") -> str:
    """A `<w:p>` with the bar followed by its numeric label in the same line."""
    jc = databar_ppr(align or "left")
    size = DATABAR_LAYOUT["size"] if size is None else size
    label_xml = (
        '<w:r><w:rPr><w:rFonts w:ascii="%s" w:hAnsi="%s"/>'
        '<w:sz w:val="%d"/><w:szCs w:val="%d"/></w:rPr>'
        '<w:t xml:space="preserve"> %s</w:t></w:r>'
        % (font, font, size, size, esc(label)) if label else "")
    return "<w:p>%s%s%s</w:p>" % (
        jc, data_bar_run(frac, width_cm, height_cm, fill, track), label_xml)


def _tc(text: str, width_cm: float, *, align: str = "left", bold: bool = False,
        size: int = None, font: str = "宋体", shade: str = None,
        grid_span: int = 0, inner_xml: str = None,
        border_color: str = "E0E0E0") -> str:
    """One `<w:tc>` with schema-ordered `tcPr`."""
    size = DATABAR_LAYOUT["size"] if size is None else size
    pr = ['<w:tcW w:w="%d" w:type="dxa"/>' % int(width_cm * TWIP_CM)]
    if grid_span:
        pr.append('<w:gridSpan w:val="%d"/>' % grid_span)
    if shade:
        pr.append('<w:shd w:val="clear" w:color="auto" w:fill="%s"/>' % shade)
    pr.append('<w:vAlign w:val="%s"/>' % DATABAR_LAYOUT["valign"])
    content = inner_xml if inner_xml is not None else (
        '<w:p>%s<w:r><w:rPr>'
        '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" '
        'w:eastAsia="%s"/>%s<w:sz w:val="%d"/><w:szCs w:val="%d"/></w:rPr>'
        '<w:t xml:space="preserve">%s</w:t></w:r></w:p>'
        % (databar_ppr(align), font, "<w:b/>" if bold else "",
           size, size, esc(text)))
    return '<w:tc><w:tcPr>%s</w:tcPr>%s</w:tc>' % ("".join(pr), content)


def data_bar_title_row(title: str, grid_vals, *, font: str = "宋体",
                       size: int = None, shade: str = None) -> str:
    """The spanning title row, as a reusable `<w:tr>` fragment.

    `dataBarTable` uses it when building a table; `dataBar` uses it when an
    existing table has to be brought up to the standard layout.
    """
    L = DATABAR_LAYOUT
    size = L["size"] if size is None else size
    shade = L["header_shade"] if shade is None else shade
    tc = (
        '<w:tc><w:tcPr><w:tcW w:w="%d" w:type="dxa"/>'
        '<w:gridSpan w:val="%d"/><w:shd w:val="clear" w:color="auto" w:fill="%s"/>'
        '<w:vAlign w:val="%s"/></w:tcPr>'
        '<w:p>%s<w:r><w:rPr><w:rFonts w:ascii="Times New Roman" '
        'w:hAnsi="Times New Roman" w:eastAsia="%s"/><w:b/>'
        '<w:sz w:val="%d"/><w:szCs w:val="%d"/></w:rPr>'
        '<w:t xml:space="preserve">%s</w:t></w:r></w:p></w:tc>'
        % (sum(grid_vals), len(grid_vals), shade, L["valign"],
           databar_ppr("center"), font,
           size + L["span_size_delta"], size + L["span_size_delta"], esc(title)))
    return ('<w:tr><w:trPr><w:trHeight w:val="%d" w:hRule="exact"/>'
            '<w:tblHeader/></w:trPr>%s</w:tr>'
            % (L["row_height_twips"], tc))


def data_bar_table(columns, rows, *, span_title: str = "", total: float = None,
                   total_label: str = "", value_column: int = 1,
                   bar_column: int = -1, widths_cm=(), bar_width_cm: float = None,
                   bar_height_cm: float = None, fill: str = None,
                   track: str = None, header_shade: str = None,
                   border_color: str = None, num_fmt: str = "%.2f%%",
                   font: str = "宋体", size: int = None,
                   caption: str = "", caption_size: int = None) -> str:
    """A complete survey-style table whose last column holds in-cell data bars.

    `rows` is a list of row lists; `value_column` picks the numeric column.
    `total` defaults to the sum of that column — every fraction and every
    label is derived, never hard-coded. `bar_column` defaults to the last
    column. The two-row header (optional spanning title + column names) and
    the optional total row follow the questionnaire-report convention.
    """
    L = DATABAR_LAYOUT
    bar_width_cm = L["bar_width_cm"] if bar_width_cm is None else bar_width_cm
    bar_height_cm = L["bar_height_cm"] if bar_height_cm is None else bar_height_cm
    fill = L["fill"] if fill is None else fill
    track = L["track"] if track is None else track
    header_shade = L["header_shade"] if header_shade is None else header_shade
    border_color = L["border_color"] if border_color is None else border_color
    size = L["size"] if size is None else size
    caption_size = size if caption_size is None else caption_size
    ncol = len(columns)
    bar_col = bar_column if bar_column >= 0 else ncol + bar_column
    widths = list(widths_cm) if widths_cm else databar_widths(ncol)
    if len(widths) != ncol:
        raise ValueError("widths must have one entry per column")
    nums = []
    for r in rows:
        try:
            nums.append(float(r[value_column]))
        except (TypeError, ValueError, IndexError):
            nums.append(None)
    denom = float(total) if total is not None else sum(v for v in nums if v is not None)
    if denom <= 0:
        raise ValueError("total must be positive (or derived from the value column)")

    edges = ("top", "left", "bottom", "right", "insideH", "insideV")
    borders = "<w:tblBorders>%s</w:tblBorders>" % "".join(
        '<w:%s w:val="single" w:sz="%d" w:space="0" w:color="%s"/>'
        % (e, L["border_sz"], border_color) for e in edges)
    grid_vals = [int(w * TWIP_CM) for w in widths]
    tbl_pr = (
        '<w:tblPr><w:tblW w:w="%d" w:type="dxa"/><w:jc w:val="center"/>%s'
        '<w:tblLayout w:type="fixed"/>'
        '<w:tblCellMar><w:top w:w="%d" w:type="dxa"/><w:left w:w="%d" w:type="dxa"/>'
        '<w:bottom w:w="%d" w:type="dxa"/><w:right w:w="%d" w:type="dxa"/></w:tblCellMar>'
        '<w:tblLook w:val="04A0" '
        'w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" '
        'w:noHBand="0" w:noVBand="1"/></w:tblPr>'
        % (sum(grid_vals), borders,
           L["margin_tb_twips"], L["margin_lr_twips"],
           L["margin_tb_twips"], L["margin_lr_twips"]))
    grid = "<w:tblGrid>%s</w:tblGrid>" % "".join(
        '<w:gridCol w:w="%d"/>' % gv for gv in grid_vals)
    out = [tbl_pr, grid]
    tr_pr = ('<w:trPr><w:trHeight w:val="%d" w:hRule="exact"/>%%s</w:trPr>'
             % L["row_height_twips"])
    aligns = ["left" if i == 0 or i == bar_col else "center" for i in range(ncol)]

    if span_title:
        out.append(data_bar_title_row(span_title, grid_vals, font=font,
                                      size=size, shade=header_shade))

    heads = "".join(
        _tc(c, widths[i], align=aligns[i], shade=header_shade, font=font, size=size)
        for i, c in enumerate(columns))
    out.append("<w:tr>%s%s</w:tr>" % (tr_pr % "<w:tblHeader/>", heads))

    for ridx, r in enumerate(rows):
        cells = []
        for i in range(ncol):
            val = r[i] if i < len(r) else ""
            if i == bar_col:
                frac = (nums[ridx] / denom) if nums[ridx] is not None else 0.0
                label = num_fmt % (frac * 100) if nums[ridx] is not None else ""
                inner = data_bar_paragraph(
                    frac, label, bar_width_cm, bar_height_cm, fill, track,
                    size=size)
                cells.append(_tc("", widths[i], inner_xml=inner, font=font))
            else:
                cells.append(_tc(str(val), widths[i], align=aligns[i],
                                 font=font, size=size))
        out.append("<w:tr>%s%s</w:tr>" % (tr_pr % "", "".join(cells)))

    if total_label:
        cells = []
        for i in range(ncol):
            val = (total_label if i == 0 else
                   ("%g" % denom if i == value_column else ""))
            cells.append(_tc(val, widths[i], align=aligns[i],
                             shade=header_shade, font=font, size=size))
        out.append("<w:tr>%s%s</w:tr>" % (tr_pr % "", "".join(cells)))
    tbl = "<w:tbl>%s</w:tbl>" % "".join(out)
    if caption:
        cap_p = (
            '<w:p>%s<w:r><w:rPr>'
            '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" '
            'w:eastAsia="%s"/><w:b/><w:sz w:val="%d"/><w:szCs w:val="%d"/>'
            '</w:rPr><w:t xml:space="preserve">%s</w:t></w:r></w:p>'
            % (databar_ppr("center", after=L["caption_after"]),
               font, caption_size, caption_size, esc(caption)))
        return cap_p + tbl
    return tbl


def _split_top_level(xml: str):
    """Split a fragment into its top-level element chunks.

    Small regex scanner instead of lxml — capabilities.py stays dependency
    free so the builders can run anywhere `apply` runs.
    """
    chunks = []
    i, n = 0, len(xml)
    while i < n:
        if xml[i] != "<":
            i += 1
            continue
        m = re.match(r"<([A-Za-z_][\w:.\-]*)([^>]*)>", xml[i:])
        if not m:
            i += 1
            continue
        name = m.group(1)
        start = i
        if m.group(2).rstrip().endswith("/"):
            i += m.end()
        else:
            cm = re.compile(r"</%s\s*>" % re.escape(name)).search(xml, i + m.end())
            i = cm.end() if cm else i + m.end()
        chunks.append(xml[start:i])
    return chunks


# CT_EffectList is an xsd:sequence — order is enforced, not optional.
_EFFECT_ORDER = ("blur", "fillOverlay", "glow", "innerShdw", "outerShdw",
                 "prstShdw", "reflection", "softEdge")


def _order_effect_lst(body_xml: str) -> str:
    """Sort <a:effectLst> children into schema order.

    Word itself is lenient, but any XSD validator rejects e.g. a glow placed
    after an outerShdw, so normalise here rather than making callers know the
    sequence.
    """
    chunks = _split_top_level(body_xml)
    if len(chunks) < 2:
        return body_xml
    strays = [c for c in chunks if not c.lstrip().startswith("<a:")]
    if strays:
        return body_xml
    def rank(chunk):
        m = re.match(r"<a:(\w+)", chunk.lstrip())
        name = m.group(1) if m else ""
        return _EFFECT_ORDER.index(name) if name in _EFFECT_ORDER else len(_EFFECT_ORDER)
    return "".join(sorted(chunks, key=rank))


def picture_run(relationship_id: str, cx_cm: float, cy_cm: float, name: str,
                crop=None, lum=None, effects: str = "", floating: bool = False,
                wrap_text: str = "bothSides", offset_x_cm: float = 0.0,
                offset_y_cm: float = 0.0, allow_overlap: bool = True,
                behind_doc: bool = False) -> str:
    """A picture as a paragraph.

    `crop` is a 4-tuple of per-mille insets `(left, top, right, bottom)`;
    `lum` is `(brightness, contrast)`; `effects` is raw `<a:effectLst>`
    content (glow, shadow, softEdge). `floating=True` produces a
    `<wp:anchor>` with a wrap element instead of an inline drawing.

    Floating placement (`offset_x_cm` / `offset_y_cm` /
    `allow_overlap` / `behind_doc`): the anchor is positioned from the
    column and the line, so a zero offset pins the picture to the anchor
    paragraph's left edge. Two floating objects anchored in the same
    paragraph therefore land on the very same spot — and because
    `allowOverlap` defaults to on, Word stacks them there instead of
    pushing one aside. Give each floating object its own offset, or pass
    `allow_overlap=False` to forbid stacking.

    A floating picture's wrap also governs how *following* content flows:
    with `wrapSquare` a picture that eats most of the column width leaves
    too little room for wide inline drawings on the same page, and Word
    squeezes those over the right margin. Prefer inline drawings for
    layout-critical figures and reserve floating for a deliberate
    text-wrapping effect.
    """
    cx, cy = int(cx_cm * CM), int(cy_cm * CM)
    off_x, off_y = int(offset_x_cm * CM), int(offset_y_cm * CM)
    src_rect = '<a:srcRect l="%d" t="%d" r="%d" b="%d"/>' % crop if crop else ""
    lum_xml = '<a:lum bright="%d" contrast="%d"/>' % lum if lum else ""
    # `effects` is documented as the inner content of <a:effectLst>, but a
    # full wrapper is a natural thing to paste in — strip it rather than
    # emit a nested <a:effectLst> (which fails XSD).
    body_xml = effects.strip()
    if body_xml.startswith("<a:effectLst"):
        body_xml = body_xml[body_xml.find(">") + 1:]
        tail = "</a:effectLst>"
        if body_xml.endswith(tail):
            body_xml = body_xml[:-len(tail)]
    body_xml = _order_effect_lst(body_xml)
    effect_xml = "<a:effectLst>%s</a:effectLst>" % body_xml if body_xml else ""
    pic = (
        '<pic:pic><pic:nvPicPr><pic:cNvPr id="%d" name="%s"/><pic:cNvPicPr/></pic:nvPicPr>'
        '<pic:blipFill><a:blip r:embed="%s">%s</a:blip>%s'
        '<a:stretch><a:fillRect/></a:stretch></pic:blipFill>'
        '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="%d" cy="%d"/></a:xfrm>'
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>%s</pic:spPr></pic:pic>'
    ) % (next_id(), esc(name), relationship_id, lum_xml, src_rect, cx, cy, effect_xml)
    if not floating:
        return (
            '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing>'
            '<wp:inline distT="0" distB="0" distL="0" distR="0">'
            '<wp:extent cx="%d" cy="%d"/><wp:effectExtent l="0" t="0" r="0" b="0"/>'
            '<wp:docPr id="%d" name="%s"/>'
            '<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>'
            '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
            '%s</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>'
        ) % (cx, cy, next_id(), esc(name), pic)
    # ST_WrapText is {bothSides, left, right, largest} — "square" is the
    # *shape* of the wrap, not the text-flow value. Accept the colloquial
    # "square" (Word's 四周型环绕) and switch the element to wrapSquare.
    wrap_style = "tight"
    if wrap_text in ("square", "wrapSquare"):
        wrap_style, wrap_text = "square", "bothSides"
    elif wrap_text not in ("bothSides", "left", "right", "largest"):
        wrap_text = "bothSides"
    if wrap_style == "square":
        wrap_xml = '<wp:wrapSquare wrapText="%s"/>' % wrap_text
    else:
        wrap_xml = ('<wp:wrapTight wrapText="%s"><wp:wrapPolygon edited="0">'
                    '<wp:start x="0" y="0"/><wp:lineTo x="0" y="21600"/>'
                    '<wp:lineTo x="21600" y="21600"/><wp:lineTo x="21600" y="0"/>'
                    '<wp:lineTo x="0" y="0"/></wp:wrapPolygon></wp:wrapTight>') % wrap_text
    return (
        '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing>'
        '<wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" '
        'relativeHeight="251658240" behindDoc="%d" locked="0" layoutInCell="1" allowOverlap="%d">'
        '<wp:simplePos x="0" y="0"/>'
        '<wp:positionH relativeFrom="column"><wp:posOffset>%d</wp:posOffset></wp:positionH>'
        '<wp:positionV relativeFrom="line"><wp:posOffset>%d</wp:posOffset></wp:positionV>'
        '<wp:extent cx="%d" cy="%d"/><wp:effectExtent l="0" t="0" r="0" b="0"/>'
        '%s'
        '<wp:docPr id="%d" name="%s"/>'
        '<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>'
        '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
        '%s</a:graphicData></a:graphic></wp:anchor></w:drawing></w:r></w:p>'
    ) % (1 if behind_doc else 0, 1 if allow_overlap else 0, off_x, off_y,
         cx, cy, wrap_xml, next_id(), esc(name), pic)


def chart_reference_run(relationship_id: str, cx_cm: float = 11.0,
                        cy_cm: float = 5.5, name: str = "图表") -> str:
    """A `<c:chart>` reference wrapped as an inline drawing. The chart part
    itself comes from `chart_part()`."""
    return wrap_inline(
        '<c:chart xmlns:c="%s" xmlns:r="%s" r:id="%s"/>' % (NS["c"], NS["r"], relationship_id),
        cx_cm, cy_cm, name,
    )


def ink_run(points, color: str = "1F3A5F", width_pt: float = 2.0,
            cx_cm: float = 5.0, cy_cm: float = 2.0) -> str:
    """Freehand ink as a VML polyline (`v:shape` with a `v:path`).

    Word's native ink uses InkML plus a `<w14:ink>` extension; a VML
    polyline renders identically for static output and stays in the parts
    that basic schema covers, at the cost of losing stroke pressure /
    replay. `points` is a list of (x, y) in a 0..1000 space. JSON configs
    deliver lists, so coerce each point to a tuple for `%` formatting.
    """
    points = [tuple(p) for p in points]
    # VML style wants points, the API takes centimetres — 72/2.54, not 72
    # (assuming inches here inflated every stroke box by 2.54x).
    box_w_pt = cx_cm * 72.0 / 2.54
    box_h_pt = cy_cm * 72.0 / 2.54
    # An explicit coordsize keeps the path 1:1 with the point space; without
    # it VML falls back to its own default grid and the stroke is rescaled.
    coord_x = max([p[0] for p in points] + [1])
    coord_y = max([p[1] for p in points] + [1])
    d = "m%d,%d" % (points[0][0], points[0][1]) + "".join(
        " l%d,%d" % (x, y) for x, y in points[1:]
    )
    return (
        '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r>'
        '<w:pict><v:shape id="inkStroke%d" type="#_x0000_t201" '
        'style="width:%.1fpt;height:%.1fpt" coordsize="%d,%d" '
        'strokecolor="#%s" strokeweight="%.1fpt" '
        'fillcolor="none"><v:path shadowok="f" strokeok="t" fillok="f" '
        'gradientshapeok="f" textpathok="f" o:connecttype="custom" '
        'o:connectlocs="%s" v="%s"/></v:shape></w:pict></w:r></w:p>'
    ) % (next_id(), box_w_pt, box_h_pt, coord_x, coord_y, color, width_pt,
         ";".join("%d,%d" % p for p in points), d)


def symbol_char_code(value) -> str:
    """Normalise a `w:sym@w:char` value to `ST_ShortHexNumber`.

    The attribute is a 1-4 digit **hex** token, so the literal glyph
    ("→"), a `U+` spelling ("U+2192") and a decimal code point are all
    invalid as written and fail XSD validation with an unhelpful message.
    Accept every reasonable spelling and emit the canonical one:

        "→"  ·  "U+2192"  ·  "0x2192"  ·  "2192"  →  "2192"
        8594 (int)                                 →  "2192"
        167                                        →  "00A7"

    Rules that resolve the ambiguity between hex and decimal strings:
    4 characters or fewer made of hex digits is *already* a code — that is
    exactly the shape ST_ShortHexNumber allows, and how every symbol table
    (Wingdings "F0FC", "2192") writes them. Five digits or more of pure
    digits cannot be a code, so it is read as a decimal code point.
    """
    if isinstance(value, bool):
        raise ValueError("symbol char must be a hex code, U+ code, decimal "
                         "code point or the glyph itself — got %r" % (value,))
    if isinstance(value, int):
        cp = value
    else:
        text = str(value).strip()
        if not text:
            raise ValueError("symbol char is empty")
        low = text.lower()
        if low.startswith("u+"):
            cp = int(low[2:], 16)
        elif low.startswith("0x"):
            cp = int(low[2:], 16)
        elif len(text) <= 4 and all(c in "0123456789abcdefABCDEF" for c in text):
            return text.upper()
        elif text.isdigit():
            cp = int(text)
        elif len(text) == 1:
            cp = ord(text)
        else:
            raise ValueError("symbol char %r is not usable: pass a single "
                             "glyph, its hex code (\"2192\"), a U+ spelling "
                             "(\"U+2192\") or a decimal code point" % (text,))
    if cp < 0 or cp > 0xFFFF:
        raise ValueError("symbol char U+%04X is outside ST_ShortHexNumber — "
                         "the attribute only carries one UTF-16 code unit "
                         "(BMP, U+0000–U+FFFF)" % cp)
    return "%04X" % cp if cp > 0xFF else "%02X" % cp


def symbol_run(font: str = "Wingdings", char: str = "F0FC", size_half_pt: int = 28) -> str:
    """A `w:sym` glyph run (Windings / Webdings / Symbol).

    `char` accepts the glyph itself, a hex code, a `U+` spelling or a
    decimal code point — see `symbol_char_code()` for the rules.

    Note the trailing `\u3000` sits in its own run in `symbol_paragraph` —
    a full-width space after the last run gets parsed as character data of
    `<w:p>` and fails the element-only content model.
    """
    code = symbol_char_code(char)
    return ('<w:r><w:rPr><w:rFonts w:ascii="%s" w:hAnsi="%s"/>'
            '<w:sz w:val="%d"/></w:rPr><w:sym w:font="%s" w:char="%s"/></w:r>'
            ) % (font, font, size_half_pt, font, code)


def symbol_paragraph(symbols, style: str = "BodyText") -> str:
    """A paragraph of symbol runs; spacing is carried by dedicated runs so
    no bare text lands directly inside `<w:p>`."""
    runs = ""
    for i, (font, char) in enumerate(symbols):
        runs += symbol_run(font, char)
        if i < len(symbols) - 1:
            runs += '<w:r><w:t xml:space="preserve">　</w:t></w:r>'
    return ('<w:p><w:pPr><w:pStyle w:val="%s"/></w:pPr>%s</w:p>' % (style, runs))


# --------------------------------------------------------------------------
# Charts (part + data source)
# --------------------------------------------------------------------------

CHART_CT = "application/vnd.openxmlformats-officedocument.drawingml.chart+xml"
CHART_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart"
CHART_COLOR_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/package"

# Pie/doughnut slices need explicit per-point colours the moment anything else
# depends on them — the leader line has to match its wedge, and a theme cycle
# gives no handle on which colour a slice got. Twelve entries cover a typical
# "top N + 其他" breakdown without repeating; longer lists wrap.
PIE_COLORS = [
    "2E86DE", "48C9B0", "F4D03F", "EB984E", "58D68D", "5D6D7E",
    "EC7063", "AF7AC5", "AAB7B8", "F5B7B1", "7FB3D5", "82E0AA",
]

# A pie/doughnut with no pinned plot area is drawn at about 80% of the frame
# height by both Word and WPS; label coordinates are computed against that.
RING_RADIUS_RATIO = 0.40

#: Families whose labels sit on a ring and therefore share one layout engine.
#: `pie3d` must be here: its `pie3DChart` group accepts the same dLblPos /
#: dLbl / leaderLines as `pieChart`, and WPS's own fallback for an unlabelled
#: 3-D pie places the text visibly off its wedge. `ofpie` is deliberately out:
#: it has a second plot with its own geometry.
PIE_LABEL_FAMILIES = ("pie", "pie3d", "doughnut")

#: A single right-hand column of callouts. WPS ignores `a:pPr/@algn` on chart
#: labels and only honours non-negative `inner` coordinates, so a left column
#: would grow its text back across the ring. Two columns are not deliverable.
LABEL_COLUMN = "single-right"

#: Up to this many slices, `c:dLblPos="outEnd"` alone is both the closest and
#: the most accurate layout for a SOLID pie: the renderer puts each label just
#: outside ITS OWN wedge, on the wedge's mid-angle, with zero offset. Manual
#: coordinates are strictly worse here — WPS pushes the whole column toward
#: the right edge, so a left-hand wedge's label ends up far from its wedge.
LABEL_RING_FIT_MAX = 6

#: Two-sided callout geometry for doughnut charts. `factor` mode means x/y are
#: offsets from each label's DEFAULT position (MS-OI29500 21.2.3.20), not
#: absolute plot-fraction coordinates. That is the only mode in which WPS
#: actually moves a label to the left of the ring: with `edge` it ignores any
#: left-hand x and pins the text against the ring's left edge, where the text
#: covers the slices.
LABEL_SIDED_MODE = "factor"
#: Tuned by WPS render sweeps (-0.10/-0.15/-0.20/-0.25/-0.28/-0.35/-0.45).
#: Larger offsets make the horizontal leader segment needlessly long (the
#: user's "线还是过长了"); -0.10 puts the top-left callouts on the ring and
#: -0.28/+0.12 puts the right-hand label on top of its slice. -0.20/+0.15 is
#: the shortest pair that keeps every callout off the ring AND leaves a short,
#: legible leader segment — visually the closest to an Excel-style callout.
LABEL_SIDED_LEFT = -0.20      # fraction of chart width, left column
LABEL_SIDED_RIGHT = 0.15      # fraction of chart width, right column
#: Hard cap for the delivery gate: no callout offset may exceed this, or the
#: leader lines grow long again.
LABEL_LEADER_MAX_OFFSET = 0.25
#: WPS still de-collides y itself in factor mode. Its two top-most callouts
#: come out closer than all the others, so nudge the top one(s) up; this is
#: the vertical-even-spacing step of ECharts/VChart label layout, expressed
#: as offsets WPS will honour.
LABEL_SIDED_TOP_DY = -0.10
LABEL_SIDED_SECOND_DY = -0.02
LABEL_SIDED_TOP_DY_SMALL = -0.08

#: "Only crowded slices get a leader line" (user-supplied target style).
#: A slice whose share of the ring's circumference is below this fraction has
#: no room for its own label near the wedge, so it is moved out into a column
#: and gets a leader line. Everything else stays put against its own wedge.
#: 0.10 at the default 9 pt label is the value that reproduces the target on
#: both the 5-slice and the 8-slice WPS probes: it selects {9.5%, 4.0%} and
#: {8.6%, 6.4%, 4.8%, 4.3%} respectively. Scaled with label size, since a
#: bigger label needs a bigger arc of the ring.
LABEL_CROWD_SHARE = 0.10
#: A calm (uncrowded) label still needs a small nudge, or WPS puts the text
#: INSIDE the ring band. This is the largest offset that does NOT make WPS
#: draw a leader line: WPS sweeps at 0.10 / 0.13 / 0.16 / 0.20 showed extra
#: lines appearing from 0.13 onward on the right-hand 42% label.
LABEL_CALM_OFFSET = 0.10

#: `labels.leader_lines: "slice"` — ONE SOLID COLOUR PER LEADER LINE.
#: ECMA-376 has no per-point leader line: `CT_DLbl` has no `leaderLines`
#: child, and the series-level `c:dLbls/c:leaderLines` carries exactly one
#: `a:ln`. WPS maps an `a:gradFill` on that single line to EACH line's own
#: geometry, so a hard-edged band gradient splits one leader into several
#: colours (WPS probes: 4/8-band, rotWithShape/scaled/a:lin ang variants all
#: show a purple->red->grey->blue line). `c:dLbl/c:spPr/a:ln` colours the
#: label's TEXT BOX BORDER, not its leader. The only renderer-honoured way to
#: get "one line = one wedge colour" is to switch the native line off and draw
#: one editable DrawingML POLYLINE per crowded wedge at document level.
#: Native leaders are polylines too: a short horizontal run from the callout,
#: then an angled run into the middle of the wedge's ring band. A single
#: straight line from label to wedge misses both ends and looks crooked.
LEADER_SLICE_MODE = "slice"
LEADER_SHAPE_WIDTH = 12700          # 1 pt, same as the native line
#: Geometry is normalised to the chart's extent, measured on the 8-slice
#: doughnut rendered by WPS (cx/cy = 1.9737). Callouts are de-collided
#: into a column starting at 0.108 of the height.
LEADER_ASPECT_REF = 1.9737
#: Measured WPS leader paths for the reference doughnut, in callout order
#: (top -> bottom). Each entry is callout end -> radial knee -> OUTER EDGE of
#: its own wedge. Leading from the edge (not the middle of the ring band) is
#: what Excel-style coloured callout leaders do, and it keeps the colour next
#: to the slice it belongs to. A circle-intersection model misses by up to
#: 45 px, so these measured polylines are the default calibration;
#: `leader_calibration` overrides them per slice index for another renderer.
LEADER_REF_PATHS = (
    ((0.3359, 0.1063), (0.4695, 0.0847), (0.4716, 0.1130)),
    ((0.2956, 0.2085), (0.4125, 0.1173), (0.4185, 0.1436)),
    ((0.2508, 0.2869), (0.3509, 0.2006), (0.3611, 0.2212)),
    ((0.2138, 0.4040), (0.2973, 0.3981), (0.3080, 0.4035)),
)
LEADER_OUT_R = 0.391               # outer radius / chart height
LEADER_KNEE = 0.022                # radial run outside the wedge edge
LEADER_LABEL_X_ANCHOR = 0.142
LEADER_LABEL_X_SPAN = 0.152
LEADER_LABEL_Y_FIRST = 0.108
LEADER_LABEL_Y_STEP = 0.099

#: FIXED STANDARD FOR RING CHARTS, selected by `c:holeSize` alone (no caller
#: flag needed). The two families deliberately LOOK different:
#:   粗环 (hole < 70) — `slice`: native leaders OFF, one editable solid-colour
#:     polyline per crowded wedge, starting at the wedge's OUTER EDGE.
#:   细环 (hole >= 70) — native leaders ON, starting at the MIDDLE of the
#:     ring band (that is where WPS/PowerPoint anchor them), in ONE neutral
#:     colour. Slices are short on a thin ring; a coloured line there reads as
#:     an extra data series rather than an annotation.
#: Explicit `labels.leader_lines` always wins; `LEADER_BAND_MODE` keeps the
#: old hard-edged gradient look available for callers that ask for it.
RING_HOLE_THIN_MIN = 70
RING_THIN_LEADER_COLOR = "808080"
LEADER_BAND_MODE = "band"
LEADER_NATIVE_MODE = True


def ring_leader_mode(kind, hole_size=55):
    """Return the mandated leader standard for a ring chart, else None.

    `kind` is already normalised; `hole_size` comes from the same opts that
    `chart_part()` uses to write `c:holeSize`, so generation and gate agree.
    """
    if normalize_chart_kind(kind) != "doughnut":
        return None
    try:
        thin = int(hole_size) >= RING_HOLE_THIN_MIN
    except (TypeError, ValueError):
        thin = False
    return LEADER_NATIVE_MODE if thin else LEADER_SLICE_MODE


# Every accepted spelling of `kind`, mapped to one canonical family. Aliases
# exist because "bar" is ambiguous in the wild: a Chinese user asking for 条形图
# means the horizontal one, an English user asking for a bar chart usually means
# vertical columns. `bar`/`column` = vertical, `barh` = horizontal.
CHART_KINDS = {
    "bar": dict(group="barChart", axes="cartesian", bar_dir="col"),
    "barh": dict(group="barChart", axes="cartesian", bar_dir="bar"),
    "pie": dict(group="pieChart", axes=None, vary_colors=True),
    "doughnut": dict(group="doughnutChart", axes=None, vary_colors=True),
    "radar": dict(group="radarChart", axes="radar"),
    "line": dict(group="lineChart", axes="cartesian"),
    "area": dict(group="areaChart", axes="cartesian"),
    # XY families read `series[].xValues` instead of shared categories.
    "scatter": dict(group="scatterChart", axes="xy"),
    "bubble": dict(group="bubbleChart", axes="xy"),
    "stock": dict(group="stockChart", axes="cartesian", min_series=3),
    "ofpie": dict(group="ofPieChart", axes=None, vary_colors=True),
    # 3D families: Word draws the perspective; WPS PDF export degrades them
    # to their 2D equivalent, but the OOXML is standard and editable.
    "bar3d": dict(group="bar3DChart", axes="3d", bar_dir="col"),
    "pie3d": dict(group="pie3DChart", axes=None, vary_colors=True),
    "line3d": dict(group="line3DChart", axes="3d"),
    "area3d": dict(group="area3DChart", axes="3d"),
    "surface3d": dict(group="surface3DChart", axes="3d"),
}

CHART_KIND_ALIASES = {
    "bar": "bar", "column": "bar", "columns": "bar", "col": "bar",
    "barh": "barh", "hbar": "barh", "horizontalbar": "barh",
    "horizontal": "barh", "条形图": "barh", "柱状图": "bar",
    "pie": "pie", "饼图": "pie",
    "doughnut": "doughnut", "donut": "doughnut", "ring": "doughnut",
    "环形图": "doughnut",
    "radar": "radar", "spider": "radar", "雷达图": "radar",
    "line": "line", "折线图": "line",
    "area": "area", "面积图": "area",
    "scatter": "scatter", "xy": "scatter", "scatterchart": "scatter",
    "散点图": "scatter", "xy散点图": "scatter",
    "bubble": "bubble", "气泡图": "bubble",
    "stock": "stock", "股价图": "stock", "k线": "stock",
    "ofpie": "ofpie", "pieofpie": "ofpie", "barofpie": "ofpie",
    "复合饼图": "ofpie", "复合条饼图": "ofpie",
    "bar3d": "bar3d", "bar3dchart": "bar3d", "column3d": "bar3d",
    "三维柱状图": "bar3d", "3d柱状图": "bar3d",
    "pie3d": "pie3d", "三维饼图": "pie3d", "3d饼图": "pie3d",
    "line3d": "line3d", "三维折线图": "line3d",
    "area3d": "area3d", "三维面积图": "area3d",
    "surface3d": "surface3d", "三维曲面图": "surface3d",
}

#: Chart families WPS cannot paint at all — accepting them would deliver a
#: rectangle with a title. `surfaceChart` (2D wireframe) is the one case.
CHART_UNSUPPORTED = ("surfaceChart",)

# `c:dLblPos` allowed values differ per family; an out-of-family value makes
# Word drop the whole label block, so the default is only applied where the
# value is known to be legal.
_LBL_POS = {
    "bar": ("ctr", "inBase", "inEnd", "outEnd"),
    "barh": ("ctr", "inBase", "inEnd", "outEnd"),
    "line": ("ctr", "l", "r", "t", "b"),
    "area": ("ctr",),
    "radar": ("ctr", "l", "r", "t", "b"),
    "pie": ("bestFit", "ctr", "inEnd", "outEnd"),
    "doughnut": ("bestFit", "ctr", "inEnd", "outEnd"),
    "scatter": ("ctr", "l", "r", "t", "b"),
    "bubble": ("ctr", "l", "r", "t", "b"),
    "ofpie": ("bestFit", "ctr", "inEnd", "outEnd"),
    "pie3d": ("bestFit", "ctr", "inEnd", "outEnd"),
    "bar3d": ("ctr", "inBase", "inEnd", "outEnd"),
    "line3d": ("ctr", "l", "r", "t", "b"),
    "area3d": ("ctr",),
}

_LEGEND_POS = {"b": "b", "r": "r", "l": "l", "t": "t", "tr": "tr",
               "bottom": "b", "right": "r", "left": "l", "top": "t"}


def normalize_chart_kind(kind) -> str:
    """Map any accepted spelling to a canonical family, or raise."""
    key = str(kind or "bar").strip().lower().replace("_", "").replace("-", "")
    canon = CHART_KIND_ALIASES.get(key)
    if canon is None:
        raise ValueError(
            "unknown chart kind %r — use one of: %s"
            % (kind, ", ".join(sorted(CHART_KINDS))))
    return canon


def _a_fill(color=None, gradient=None, alpha=None) -> str:
    """`a:solidFill` or `a:gradFill` for a series / data point.

    `gradient` accepts a list of hex colours, or a dict with `from` / `to`
    (+ optional `angle` in 60000ths of a degree).

    `alpha` is a 0–100 opacity percentage. Filled radar charts need it: two
    opaque fills stack into one, and the series drawn last hides the one
    underneath. OOXML stores it as thousandths of a percent.
    """
    if gradient:
        if isinstance(gradient, dict):
            stops = [gradient.get("from", "FFFFFF"), gradient.get("to", "000000")]
            angle = int(gradient.get("angle", 5400000))
        else:
            stops = list(gradient)
            angle = 5400000
        if len(stops) < 2:
            return _a_fill(color=stops[0] if stops else color, alpha=alpha)
        pos = [int(round(100000 * i / (len(stops) - 1))) for i in range(len(stops))]
        gs = "".join('<a:gs pos="%d"><a:srgbClr val="%s"/></a:gs>' % (p, str(c).lstrip("#"))
                     for p, c in zip(pos, stops))
        return ('<a:gradFill rotWithShape="1"><a:gsLst>%s</a:gsLst>'
                '<a:lin ang="%d" scaled="0"/></a:gradFill>' % (gs, angle))
    if color:
        a = ('<a:alpha val="%d"/>' % int(round(float(alpha) * 1000))
             if alpha not in (None, "", 100) else "")
        return ('<a:solidFill><a:srgbClr val="%s">%s</a:srgbClr></a:solidFill>'
                % (str(color).lstrip("#"), a))
    return ""


def _chart_title(title, size_pt=None) -> str:
    if not title:
        return '<c:autoTitleDeleted val="1"/>'
    rpr = ""
    if size_pt:
        rpr = '<a:rPr lang="zh-CN" sz="%d"/>' % int(round(size_pt * 100))
    return ('<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p>'
            '<a:pPr><a:defRPr sz="%d"/></a:pPr><a:r>%s<a:t>%s</a:t></a:r></a:p>'
            '</c:rich></c:tx><c:overlay val="0"/></c:title>'
            '<c:autoTitleDeleted val="0"/>'
            % (int(round((size_pt or 10.5) * 100)), rpr, esc(title)))


def _lbl_flags(labels, kind) -> str:
    """The `c:show*` block, in the order both `c:dLbls` and `c:dLbl` demand."""
    flags = (("showLegendKey", "show_legend_key", 0),
             # A radar point sits ON its category axis, so a value label lands
             # on top of the category name. Off by default there; the axis
             # grid already carries the scale.
             ("showVal", "show_val", 0 if kind == "radar" else 1),
             ("showCatName", "show_cat_name", 0),
             ("showSerName", "show_ser_name", 0),
             ("showPercent", "show_percent", 0),
             ("showBubbleSize", "show_bubble_size", 0))
    out = ""
    for tag, key, default in flags:
        val = 1 if labels.get(key, default) else 0
        # `showVal` and `showPercent` read the same cached number. With a `%`
        # numFmt the value is formatted as a percentage too, so leaving both
        # on prints "42.0%, 42.0%" — the same figure twice. A percentage
        # number format means the caller wants the share, not the raw value.
        if (key == "show_val" and labels.get("show_percent")
                and "%" in str(labels.get("numFmt") or "")):
            val = 0
        out += '<c:%s val="%d"/>' % (tag, val)
    if labels.get("separator"):
        out += '<c:separator>%s</c:separator>' % esc(labels["separator"])
    return out


def auto_label_positions(values, first_slice_ang=0.0, plot_area=None,
                         aspect=1.55, min_gap=0.058, side_gap=0.02,
                         single_column=False):
    """Place pie/doughnut callouts in one right-hand column outside the ring.

    Neither Word nor WPS lays these out itself: `outEnd` only pushes a label
    just past its wedge, so a dozen narrow slices pile up on the ring. The
    shape that reads well — one column, ordered by the wedge's vertical
    position, evenly spaced, each label tied to its wedge by a leader line —
    has to be computed, so it is computed here.

    Coordinates are fractions of the plot rectangle, which is what
    `c:manualLayout` with `layoutTarget="inner"` expects — and WPS ignores
    `outer` outright, so `inner` is the only space that works in both
    renderers. WPS also drops a `c:dLbl` whose layout holds a negative x and
    ignores `a:pPr/@algn`, so every coordinate stays in [0, 1] and no text
    alignment is emitted. The `single_column=False` branch is kept only for
    callers that explicitly ask for an experimental two-column layout; it is
    not a delivery path (see references/chart.md).

    Returns one dict per slice: {"x", "y"}.
    """
    import math

    nums = [float(v) for v in values if isinstance(v, (int, float))
            and not isinstance(v, bool) and float(v) > 0]
    if not nums:
        return []
    total = sum(nums) or 1.0

    pa = plot_area or {}
    if pa:
        px, py = float(pa.get("x", 0.0)), float(pa.get("y", 0.0))
        pw, ph = float(pa.get("w", 1.0)), float(pa.get("h", 1.0))
        r = min(pw * aspect, ph) / 2.0
    else:
        # With no pinned plot area both renderers size a pie/doughnut to
        # roughly 80% of the frame height, so the radius is 40% of it. Pinning
        # the plot area is not an option: WPS then ignores the label
        # coordinates altogether and falls back to stacking them on the ring.
        px = py = 0.0
        pw = ph = 1.0
        r = RING_RADIUS_RATIO
    cx, cy = px + pw / 2.0, py + ph / 2.0
    rx, ry = r / aspect, r

    mids = []
    acc = float(first_slice_ang)
    for v in nums:
        span = (v / total) * 360.0
        mids.append(math.radians(acc + span / 2.0))
        acc += span

    if single_column:
        # One column on the right, ordered by the wedge's VERTICAL position on
        # the ring, not its horizontal one. OOXML measures `firstSliceAng`
        # clockwise from 12 o'clock, so a midpoint at angle a sits at
        # (cx + sin(a)*rx, cy - cos(a)*ry): cos, not sin, is the vertical
        # projection (same trigonometry as Apache POI's doughnut-label recipe:
        # sin = dX, cos = -dY for a top-down y axis). The old sin-based order
        # scrambled top and bottom, so a callout sat beside a wedge on the
        # opposite side of the ring and its leader line crossed the chart at a
        # slant — the "every label is skewed" symptom. cos keeps callout y
        # monotone with wedge y.
        #
        # WPS only accepts a label x inside the plot rectangle and ignores
        # text alignment on chart labels, so a left-hand column would grow its
        # text back across the ring. ONE right column with ONE shared x is the
        # only layout that stays legible in both Word and WPS.
        order = sorted(range(len(nums)), key=lambda i: -math.cos(mids[i]))
        # y is the TOP of the label box, so the last row needs headroom for one
        # line of text; 0.78 leaves that headroom in both renderers.
        top, bottom = 0.02, 0.78
        step = (bottom - top) / max(len(nums) - 1, 1)
        x_out = max(0.02, min(0.98, cx + rx + side_gap))
        out = [None] * len(nums)
        for j, i in enumerate(order):
            out[i] = {"x": round((x_out - px) / pw, 4),
                      "y": round((top + j * step - py) / ph, 4)}
        return out

    sides = {"l": [], "r": []}
    for i, ang in enumerate(mids):
        sides["r" if math.sin(ang) >= 0 else "l"].append(i)

    out = [None] * len(nums)
    for side, idxs in sides.items():
        if not idxs:
            continue
        # Top of the ring first: a label's natural y is its wedge's y.
        idxs.sort(key=lambda i: -math.cos(mids[i]))
        ys = [cy - math.cos(mids[i]) * ry for i in idxs]
        for j in range(1, len(ys)):
            if ys[j] - ys[j - 1] < min_gap:
                ys[j] = ys[j - 1] + min_gap
        over = ys[-1] - (1.0 - min_gap / 2.0)
        if over > 0:
            ys = [y - over for y in ys]
            for j in range(1, len(ys)):
                if ys[j] - ys[j - 1] < min_gap:
                    ys[j] = ys[j - 1] + min_gap
        x = cx - rx - side_gap if side == "l" else cx + rx + side_gap
        for i, y in zip(idxs, ys):
            out[i] = {"x": round((x - px) / pw, 4),
                      "y": round((max(0.03, min(0.97, y)) - py) / ph, 4),
                      "algn": "r" if side == "l" else "l"}
    return [o or {"x": 0.5, "y": 0.5, "algn": "l"} for o in out]


def crowded_label_indices(values, label_size=9.0):
    """Slices too small to hold their own label next to the wedge.

    A label needs a horizontal run of roughly its own text width along the
    ring's outer circumference; normalised by the whole circumference, that
    is `LABEL_CROWD_SHARE` (10% at 9 pt). A slice below that share is
    "crowded": its label would sit on top of the neighbouring wedges, so it
    is moved into a side column and gets a leader line. Everything else just
    sits against its own wedge, with no leader line at all — the Excel-style
    "leader lines only where needed" rule.
    """
    nums = [float(v) for v in values if isinstance(v, (int, float))
            and not isinstance(v, bool) and float(v) > 0]
    total = sum(nums) or 1.0
    share = LABEL_CROWD_SHARE * (float(label_size or 9.0) / 9.0)
    return {i for i, v in enumerate(nums) if v / total < share}


def auto_label_offsets(values, first_slice_ang=0.0, label_size=9.0):
    """Two-sided doughnut callouts: one column per side, short leader lines.

    OOXML `c:manualLayout` with `xMode/yMode="factor"` reads x/y as offsets
    from the label's DEFAULT position (MS-OI29500 21.2.3.20). WPS ignores a
    left-hand x in `edge` mode entirely, pinning the text against the ring's
    left edge where it covers the slices; `factor` is the only mode that
    actually moves it out. y is left to the renderer (it de-collides by
    wedge angle in this mode), which is what keeps the leader line endpoints
    in the same top-to-bottom order as the wedges — the sufficient condition
    for "no crossing" used by ECharts labelLayout / Highcharts plotEdges /
    VChart's arc layout.

    Side is decided by the wedge's horizontal projection (sin of its mid
    angle, since OOXML starts at 12 o'clock and runs clockwise); the vertical
    projection (cos) only orders the small de-collision nudges for the two
    top-most calls, which WPS otherwise packs tighter than all the rest.

    Only CROWDED slices get the full column offset (`LABEL_SIDED_*`) and thus
    a leader line — WPS draws a line only when a label leaves the wedge's
    vicinity. Uncrowded slices get `LABEL_CALM_OFFSET`, enough to move their
    text out of the ring band but not enough to trigger a line. Mixed-layout
    WPS probes (8 + 8 variants) confirmed both behaviours.

    Returns one dict per slice:
    {"x", "y", "mode": "factor", "side", "crowded"}.
    """
    import math

    nums = [float(v) for v in values if isinstance(v, (int, float))
            and not isinstance(v, bool) and float(v) > 0]
    if not nums:
        return []
    total = sum(nums) or 1.0
    mids = []
    acc = float(first_slice_ang)
    for v in nums:
        span = (v / total) * 360.0
        mids.append(math.radians(acc + span / 2.0))
        acc += span

    top = sorted(range(len(nums)), key=lambda i: -math.cos(mids[i]))
    dy = {}
    if len(nums) > LABEL_RING_FIT_MAX:
        if top:
            dy[top[0]] = LABEL_SIDED_TOP_DY
        if len(top) > 1:
            dy[top[1]] = LABEL_SIDED_SECOND_DY
    elif top:
        dy[top[0]] = LABEL_SIDED_TOP_DY_SMALL

    crowded = crowded_label_indices(nums, label_size)
    out = []
    for i, a in enumerate(mids):
        side = "R" if math.sin(a) >= 0 else "L"
        if i in crowded:
            x = LABEL_SIDED_RIGHT if side == "R" else LABEL_SIDED_LEFT
            y = dy.get(i, 0.0)
        else:
            # A calm label stays by its wedge; the tiny offset only lifts the
            # text off the coloured band. 0.13+ makes WPS draw a line here.
            x = LABEL_CALM_OFFSET if side == "R" else -LABEL_CALM_OFFSET
            y = 0.0
        out.append({"x": x, "y": y,
                    "mode": LABEL_SIDED_MODE,
                    "side": side, "crowded": i in crowded})
    return out


#: `a:lin` angle (1/60000 degree) for the leader-line gradient. 16200000 =
#: 270 degrees, i.e. colour varies with the callout's VERTICAL position:
#: gradient pos=0 is the bottom of the plot, pos=100000 the top. Confirmed by
#: WPS pixel sampling (top callout blue at pos=100000, bottom green at 0).
LEADER_BAND_ANG = 16200000
LEADER_BAND_DEFAULT = "5D6D7E"


def leader_band_colors(values, colors=None, first_slice_ang=0.0):
    """Colour bands for series-level `c:leaderLines`, bottom -> top.

    `CT_DLbl` has NO `leaderLines` child in ECMA-376 — a per-point coloured
    line is not expressible, and WPS silently ignores the whole block when it
    is written there (verified: forcing every per-point line to pure red still
    renders black). The series-level `c:dLbls/c:leaderLines` IS honoured, but
    only carries ONE `a:ln` for all lines.

    A gradient fill on that single line is the one legal way out: WPS maps the
    gradient across the plot area, so each horizontal leader lands in a
    different colour band. Here the bands are ordered by the callouts'
    vertical position and coloured with their own slice colours, giving the
    Excel-style "each line matches its wedge" look. Hard-edged stops (each
    colour repeated at both ends of its band) keep the colours pure instead
    of washing them into an interpolation.
    """
    import math

    nums = [float(v) for v in values if isinstance(v, (int, float))
            and not isinstance(v, bool) and float(v) > 0]
    if not nums:
        return []
    total = sum(nums) or 1.0
    mids = []
    acc = float(first_slice_ang)
    for v in nums:
        span = (v / total) * 360.0
        mids.append(math.radians(acc + span / 2.0))
        acc += span
    # Left column dominates the callouts; order its wedges top -> bottom.
    order = sorted(range(len(nums)), key=lambda i: -math.cos(mids[i]))
    if not colors:
        colors = [PIE_COLORS[i % len(PIE_COLORS)] for i in range(len(nums))]
    out = [str(colors[i] if i < len(colors) else colors[-1]).lstrip("#")
           for i in order]
    # pos=0 is the bottom of the plot, so reverse the top -> bottom sequence.
    return list(reversed(out))


def slice_leader_shapes(values, colors=None, first_slice_ang=0.0,
                        label_size=9.0, aspect=LEADER_ASPECT_REF,
                        calibration=None):
    """Per-wedge leader POLYLINE geometry for `leader_lines: "slice"`.

    One editable polyline per CROWDED slice, from the outer end of its callout
    to the OUTER EDGE of its own wedge. Native WPS leaders are polylines: a
    short radial run off the slice edge, then an angled run to the callout.
    A single straight line instead misses the callout and the wedge, lands in
    the middle of the ring band, and reads as crooked.

    Coordinates are normalised to the chart extent (x / cx, y / cy), because
    the shapes are anchored to the same paragraph as the inline chart and so
    scale with it. OOXML starts at 12 o'clock clockwise, so the screen
    projection is x = sin(mid), y = -cos(mid).

    `calibration` is {slice index: [x0,y0,x1,y1]} (or 6/8 numbers for a
    polyline) and overrides everything for a renderer you have measured.
    Returns dicts with points / x0,y0,x1,y1 / color / index.
    """
    import math

    nums = [float(v) for v in values if isinstance(v, (int, float))
            and not isinstance(v, bool) and float(v) > 0]
    if not nums:
        return []
    total = sum(nums) or 1.0
    mids = []
    acc = float(first_slice_ang)
    for v in nums:
        span = (v / total) * 360.0
        mids.append(math.radians(acc + span / 2.0))
        acc += span
    crowded = crowded_label_indices(nums, label_size)
    order = sorted(crowded, key=lambda i: -math.cos(mids[i]))
    if not colors:
        colors = [PIE_COLORS[i % len(PIE_COLORS)] for i in range(len(nums))]
    aspect = max(float(aspect or LEADER_ASPECT_REF), 0.1)
    u = LEADER_ASPECT_REF / aspect
    use_ref = (not calibration and len(order) == len(LEADER_REF_PATHS)
               and abs(aspect - LEADER_ASPECT_REF) / LEADER_ASPECT_REF < 0.25)
    out = []
    for k, i in enumerate(order):
        a = mids[i]
        x0 = 0.5 - u * (LEADER_LABEL_X_ANCHOR - LEADER_LABEL_X_SPAN * math.sin(a))
        y0 = LEADER_LABEL_Y_FIRST + LEADER_LABEL_Y_STEP * k
        x1 = 0.5 + (LEADER_OUT_R / aspect) * math.sin(a)
        y1 = 0.5 - LEADER_OUT_R * math.cos(a)
        # Leave the wedge along its radius, then bend towards the callout.
        # A short radial run is what keeps each line attached to its OWN
        # slice edge instead of cutting across neighbouring wedges.
        kx = x1 + (LEADER_KNEE / aspect) * math.sin(a)
        ky = y1 - LEADER_KNEE * math.cos(a)
        pts = [(x0, y0), (kx, ky), (x1, y1)]
        spec = None
        if calibration:
            spec = calibration.get(str(i)) or calibration.get(i)
        if spec and len(spec) >= 4:
            f = [float(t) for t in spec[:len(spec) - len(spec) % 2]]
            pts = [(f[j], f[j + 1]) for j in range(0, len(f), 2)]
        elif use_ref:
            pts = list(LEADER_REF_PATHS[k])
        clamp = lambda v: max(0.01, min(0.99, v))
        pts = [(clamp(p), clamp(q)) for p, q in pts]
        out.append({"index": i, "points": pts,
                    "x0": pts[0][0], "y0": pts[0][1],
                    "x1": pts[-1][0], "y1": pts[-1][1],
                    "color": str(colors[i] if i < len(colors)
                                 else colors[-1]).lstrip("#")})
    return out


#: One `<w:r>` per leader: a `wp:anchor` shape positioned relative to the
#: column (horizontally) and to the chart's paragraph (vertically), so it
#: stays with the chart when text reflows. `a:custGeom` carries the native
#: two-segment path; `wps:wsp` is an ordinary editable Word shape, not a
#: raster overlay. WPS renders this polyline (verified against the native
#: grey leaders pixel by pixel); `prstGeom="line"` cannot express the knee.
_SLICE_SHAPE_RUN = (
    '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0"'
    ' simplePos="0" relativeHeight="%d" behindDoc="0" locked="0"'
    ' layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/>'
    '<wp:positionH relativeFrom="column"><wp:posOffset>%d</wp:posOffset></wp:positionH>'
    '<wp:positionV relativeFrom="paragraph"><wp:posOffset>%d</wp:posOffset></wp:positionV>'
    '<wp:extent cx="%d" cy="%d"/><wp:effectExtent l="0" t="0" r="0" b="0"/>'
    '<wp:wrapNone/><wp:docPr id="%d" name="引导线 %d"/><wp:cNvGraphicFramePr/>'
    '<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">'
    '<wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/>'
    '<a:ext cx="%d" cy="%d"/></a:xfrm>'
    '<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/>'
    '<a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="%d" h="%d">%s'
    '</a:path></a:pathLst></a:custGeom><a:noFill/>'
    '<a:ln w="%d" cap="rnd"><a:solidFill><a:srgbClr val="%s"/></a:solidFill>'
    '<a:round/></a:ln></wps:spPr><wps:bodyPr/></wps:wsp>'
    '</a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>')


def slice_leader_runs(shapes, cx_emu, cy_emu, col_w_emu, id_base=9900):
    """One solid-colour editable polyline per crowded wedge, at document level."""
    left = max(0, (int(col_w_emu) - int(cx_emu)) // 2)
    out = ""
    for k, sh in enumerate(shapes):
        pts = [(p[0] * cx_emu, p[1] * cy_emu)
               for p in (sh.get("points") or [(sh["x0"], sh["y0"]),
                                             (sh["x1"], sh["y1"])])]
        xmin, ymin = min(p[0] for p in pts), min(p[1] for p in pts)
        w = max(1, int(max(p[0] for p in pts) - xmin))
        h = max(1, int(max(p[1] for p in pts) - ymin))
        rel = [(int(p[0] - xmin), int(p[1] - ymin)) for p in pts]
        path = '<a:moveTo><a:pt x="%d" y="%d"/></a:moveTo>' % rel[0]
        path += ''.join('<a:lnTo><a:pt x="%d" y="%d"/></a:lnTo>' % p
                        for p in rel[1:])
        out += _SLICE_SHAPE_RUN % (
            251659264 + k, int(left + xmin), int(ymin), w, h,
            id_base + k, k + 1, w, h, w, h, path,
            LEADER_SHAPE_WIDTH, sh["color"])
    return out


def _leader_lines_xml(labels) -> str:
    """Series-level `c:leaderLines`: one solid colour or hard-edged bands."""
    solid = labels.get("leader_color")
    bands = labels.get("leader_bands")
    if solid and solid != "slice":
        fill = '<a:solidFill><a:srgbClr val="%s"/></a:solidFill>' % str(solid).lstrip("#")
    elif bands:
        bands = [str(c).lstrip("#") for c in bands]
        if len(bands) == 1:
            bands = bands * 2
        n = len(bands)
        gs = ""
        for j, c in enumerate(bands):
            p0 = round(j * 100000 / n)
            p1 = min(100000, round((j + 1) * 100000 / n) - 1)
            gs += ('<a:gs pos="%d"><a:srgbClr val="%s"/></a:gs>'
                   '<a:gs pos="%d"><a:srgbClr val="%s"/></a:gs>'
                   % (p0, c, p1, c))
        fill = ('<a:gradFill rotWithShape="1"><a:gsLst>%s</a:gsLst>'
                '<a:lin ang="%d" scaled="1"/></a:gradFill>'
                % (gs, LEADER_BAND_ANG))
    else:
        fill = '<a:solidFill><a:srgbClr val="%s"/></a:solidFill>' % LEADER_BAND_DEFAULT
    return ('<c:leaderLines><c:spPr><a:ln w="12700" cap="rnd">%s'
            '<a:round/></a:ln></c:spPr></c:leaderLines>' % fill)


def _chart_dlbls_per_point(labels, kind, colors, count) -> str:
    """Per-slice `c:dLbl` blocks: layout, number format, text style, flags.

    A pie/doughnut with a dozen slices needs `outEnd` labels — anything inside
    the ring collides — and an `outEnd` label is only readable when its leader
    line is visible. Leader lines are SERIES-level only (`c:dLbls`), since
    `CT_DLbl` has no such child; writing them per point produces XML WPS
    silently drops. Colour matching is done with gradient bands there instead.
    """
    pos = labels.get("position") or "outEnd"
    manual = labels.get("positions") or []
    out = ""
    for i in range(count):
        xml = '<c:dLbl><c:idx val="%d"/>' % i
        if i < len(manual):
            spec = manual[i]
            mode = spec.get("mode") if isinstance(spec, dict) else None
            if isinstance(spec, dict):
                x, y = spec.get("x"), spec.get("y")
            else:
                x, y = spec[0], spec[1]
            if x is not None and y is not None:
                # `edge`: absolute fraction of the plot rectangle. WPS silently
                # discards a whole c:dLbl when its x goes negative (or even
                # just past the plot edge), so clamp to [0,1].
                # `factor`: offset from the label's default position, where a
                # NEGATIVE x is the only way to reach the left of the ring
                # (see auto_label_offsets). Allow [-1,1] there instead.
                mode = mode if mode in ("edge", "factor") else "edge"
                lo, hi = (-1.0, 1.0) if mode == "factor" else (0.0, 1.0)
                x = max(lo, min(hi, float(x)))
                y = max(lo, min(hi, float(y)))
                xml += ('<c:layout><c:manualLayout>'
                        '<c:layoutTarget val="inner"/>'
                        '<c:xMode val="%s"/><c:yMode val="%s"/>'
                        '<c:x val="%.4f"/><c:y val="%.4f"/>'
                        '</c:manualLayout></c:layout>' % (mode, mode, x, y))
        if labels.get("numFmt"):
            xml += ('<c:numFmt formatCode="%s" sourceLinked="0"/>'
                    % esc(labels["numFmt"]))
        algn = manual[i].get("algn") if i < len(manual) and isinstance(manual[i], dict) else None
        algn = None if labels.get("_no_algn") else algn
        if labels.get("size") or labels.get("color") or algn:
            xml += ('<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr%s>'
                    '<a:defRPr sz="%d"><a:solidFill><a:srgbClr val="%s"/></a:solidFill>'
                    '</a:defRPr></a:pPr><a:endParaRPr lang="zh-CN"/></a:p></c:txPr>'
                    % (' algn="%s"' % algn if algn else "",
                       int(round(labels.get("size", 9) * 100)),
                       labels.get("color", "000000")))
        xml += '<c:dLblPos val="%s"/>' % pos
        xml += _lbl_flags(labels, kind)
        out += xml + "</c:dLbl>"
    return out


def _chart_dlbls(labels, kind, colors=None, count=0) -> str:
    """`c:dLbls` in schema order: dLbl*, numFmt, spPr, txPr, dLblPos, show*,
    separator, showLeaderLines.

    Pie and doughnut default to `outEnd`: inside the ring, a dozen labels
    overlap into an unreadable pile, which is exactly the failure this
    default removes.
    """
    if not labels:
        return ""
    out = ""
    slice_mode = labels.get("leader_lines") == LEADER_SLICE_MODE
    if (kind in PIE_LABEL_FAMILIES and count
            and labels.get("leader_lines", True)):
        out += _chart_dlbls_per_point(labels, kind, colors, count)
    if labels.get("numFmt"):
        out += ('<c:numFmt formatCode="%s" sourceLinked="0"/>'
                % esc(labels["numFmt"]))
    if labels.get("size") or labels.get("color"):
        color = labels.get("color", "000000")
        out += ('<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr>'
                '<a:defRPr sz="%d"><a:solidFill><a:srgbClr val="%s"/></a:solidFill>'
                '</a:defRPr></a:pPr><a:endParaRPr lang="zh-CN"/></a:p></c:txPr>'
                % (int(round(labels.get("size", 9) * 100)), color))
    pos = labels.get("position")
    if not pos and kind in PIE_LABEL_FAMILIES:
        pos = "outEnd"
    if pos:
        allowed = _LBL_POS.get(kind, ())
        if pos not in allowed:
            raise ValueError(
                "dLblPos %r is not valid for a %s chart — allowed: %s"
                % (pos, kind, ", ".join(allowed)))
        out += '<c:dLblPos val="%s"/>' % pos
    out += _lbl_flags(labels, kind)
    if labels.get("leader_lines", True) and kind in PIE_LABEL_FAMILIES:
        if slice_mode:
            # Native leaders are OFF: document-level solid-colour shapes draw
            # one line per crowded wedge instead. Keeping showLeaderLines=1
            # here produces a second (grey/gradient) line under every shape.
            out += '<c:showLeaderLines val="0"/>'
        else:
            out += '<c:showLeaderLines val="1"/>'
            # `c:leaderLines` follows `showLeaderLines` in CT_DLbls. WPS honours
            # the line style/colour here (verified with solid red and gradient
            # probes), while it ignores the same block inside each `c:dLbl`.
            out += _leader_lines_xml(labels)
    return "<c:dLbls>%s</c:dLbls>" % out


def _chart_dpts(colors, values, gradient=None) -> str:
    """Per-point formatting (`c:dPt`) — how a pie gets distinct slice colours."""
    if not colors:
        return ""
    out = ""
    for i in range(len(values)):
        color = colors[i] if i < len(colors) else colors[-1]
        fill = _a_fill(color=color, gradient=gradient)
        out += ('<c:dPt><c:idx val="%d"/><c:bubble3D val="0"/>'
                '<c:spPr>%s<a:ln><a:noFill/></a:ln></c:spPr></c:dPt>' % (i, fill))
    return out


def _chart_trendline(opts) -> str:
    """`c:trendline` — linear / polynomial / moving average etc.

    Sits after `c:dLbls` and before the data references in every CT_*Ser.
    """
    if not opts:
        return ""
    if opts is True:
        opts = {}
    typ = str(opts.get("type", "linear"))
    if typ not in ("linear", "log", "poly", "power", "exp", "movingAvg"):
        raise ValueError("unknown trendline type %r" % typ)
    color = str(opts.get("color", "E74C3C")).lstrip("#")
    out = '<c:trendline>'
    if opts.get("name"):
        out += '<c:name>%s</c:name>' % esc(opts["name"])
    out += ('<c:spPr><a:ln w="19050"><a:solidFill><a:srgbClr val="%s"/>'
            '</a:solidFill></a:ln></c:spPr>' % color)
    out += '<c:trendlineType val="%s"/>' % typ
    if typ == "poly":
        out += '<c:order val="%d"/>' % int(opts.get("order", 2))
    if typ == "movingAvg":
        out += '<c:period val="%d"/>' % int(opts.get("period", 2))
    out += ('<c:dispRSqr val="%d"/><c:dispEq val="%d"/>'
            % (1 if opts.get("show_r2") else 0, 1 if opts.get("show_eq") else 0))
    return out + '</c:trendline>'


def _chart_errbars(opts) -> str:
    """`c:errBars` — fixed / percentage / standard-deviation error bars."""
    if not opts:
        return ""
    if opts is True:
        opts = {}
    typ = str(opts.get("type", "percentage"))
    if typ not in ("percentage", "fixedVal", "stdDev", "stdErr", "cust"):
        raise ValueError("unknown errBars type %r" % typ)
    return ('<c:errBars><c:errDir val="%s"/><c:errBarType val="%s"/>'
            '<c:errValType val="%s"/><c:noEndCap val="%d"/><c:val val="%s"/>'
            '</c:errBars>'
            % (opts.get("dir", "y"), opts.get("bar_type", "both"), typ,
               1 if opts.get("no_end_cap") else 0, opts.get("value", 10)))


def _chart_ser(kind, s_i, s, categories, num_fmt, colors=None, gradient=None,
               labels=None, smooth=False, alpha=None, x_values=None,
               sizes=None, trendline=None, err_bars=None,
               marker_symbol=None, marker_size=None, index=None) -> str:
    """One `c:ser`, with the child order each series type demands.

    Cartesian families use `c:cat` + `c:val`; XY families (`scatter`,
    `bubble`) use `c:xVal` + `c:yVal` (+ `c:bubbleSize`), because their x
    axis is numeric and there is no shared category column.
    """
    idx = s_i if index is None else index
    col = chr(ord("B") + idx)
    last = len(categories) + 1
    xy = kind in ("scatter", "bubble")
    vals = "".join('<c:pt idx="%d"><c:v>%s</c:v></c:pt>' % (i, v)
                   for i, v in enumerate(s["values"]))
    head = ('<c:idx val="%d"/><c:order val="%d"/>'
            '<c:tx><c:strRef><c:f>Sheet1!$%s$1</c:f><c:strCache>'
            '<c:ptCount val="1"/><c:pt idx="0"><c:v>%s</c:v></c:pt>'
            '</c:strCache></c:strRef></c:tx>' % (idx, idx, col, esc(s["name"])))
    # Multi-series charts take one colour per series; using colours[0] for
    # every series painted a three-layer stacked area in a single flat tone.
    ser_color = None
    if colors and kind not in ("pie", "doughnut", "ofpie", "pie3d"):
        ser_color = colors[idx] if idx < len(colors) else colors[-1]
    fill = _a_fill(color=ser_color, gradient=gradient, alpha=alpha)
    sppr = "<c:spPr>%s</c:spPr>" % fill if fill else ""
    if kind in ("pie", "doughnut", "ofpie", "pie3d"):
        # Slice colours live on `c:dPt`, not on the series fill.
        mid = _chart_dpts(colors, s["values"]) if colors else ""
    elif kind in ("line", "line3d", "scatter", "radar"):
        sym = marker_symbol or ("circle" if s.get("marker", True) else "none")
        mid = '<c:marker><c:symbol val="%s"/><c:size val="%d"/></c:marker>' % (
            sym, int(marker_size or (5 if kind == "radar" else 6)))
    else:
        mid = ""
    if kind in ("bar", "barh"):
        mid += '<c:invertIfNegative val="0"/>'
    mid += (_chart_dlbls(labels, kind, colors=colors,
                         count=len(s["values"])) if labels else "")
    mid += _chart_trendline(trendline) + _chart_errbars(err_bars)
    if xy:
        xs = x_values if x_values is not None else list(range(1, len(s["values"]) + 1))
        xpts = "".join('<c:pt idx="%d"><c:v>%s</c:v></c:pt>' % (i, v)
                       for i, v in enumerate(xs))
        data = ('<c:xVal><c:numRef><c:f>Sheet1!$A$2:$A$%d</c:f><c:numCache>'
                '<c:formatCode>General</c:formatCode><c:ptCount val="%d"/>%s'
                '</c:numCache></c:numRef></c:xVal>'
                '<c:yVal><c:numRef><c:f>Sheet1!$%s$2:$%s$%d</c:f><c:numCache>'
                '<c:formatCode>%s</c:formatCode><c:ptCount val="%d"/>%s'
                '</c:numCache></c:numRef></c:yVal>'
                % (last, len(xs), xpts, col, col, last,
                   esc(num_fmt or "General"), len(s["values"]), vals))
        if kind == "bubble" and sizes:
            szcol = "C"  # bubble sheet: A = x, B.. = y, C (single series) = size
            zpts = "".join('<c:pt idx="%d"><c:v>%s</c:v></c:pt>'
                           % (i, v) for i, v in enumerate(sizes))
            data += ('<c:bubbleSize><c:numRef><c:f>Sheet1!$%s$2:$%s$%d</c:f>'
                     '<c:numCache><c:formatCode>General</c:formatCode>'
                     '<c:ptCount val="%d"/>%s</c:numCache></c:numRef>'
                     '</c:bubbleSize>'
                     % (szcol, szcol, len(sizes) + 1, len(sizes), zpts))
    else:
        cats = "".join('<c:pt idx="%d"><c:v>%s</c:v></c:pt>' % (i, esc(c))
                       for i, c in enumerate(categories))
        data = ('<c:cat><c:strRef><c:f>Sheet1!$A$2:$A$%d</c:f><c:strCache>'
                '<c:ptCount val="%d"/>%s</c:strCache></c:strRef></c:cat>'
                '<c:val><c:numRef><c:f>Sheet1!$%s$2:$%s$%d</c:f><c:numCache>'
                '<c:formatCode>%s</c:formatCode><c:ptCount val="%d"/>%s</c:numCache>'
                '</c:numRef></c:val>'
                % (last, len(categories), cats, col, col, last,
                   esc(num_fmt or "General"), len(categories), vals))
    tail = ('<c:smooth val="%d"/>' % (1 if smooth else 0)
            if kind in ("line", "scatter") else "")
    return '<c:ser>%s%s%s%s%s</c:ser>' % (head, sppr, mid, data, tail)


def _chart_axis(tag, ax_id, cross_id, pos, opts, cat=False,
                crosses=None, delete=False) -> str:
    """`c:catAx` / `c:valAx` in schema order.

    Order is load-bearing: `c:numFmt` must follow `c:title` and precede
    `c:majorTickMark`; `c:majorUnit` only exists on a value axis and only after
    `c:crossBetween`.
    """
    o = opts or {}
    grid = ""
    if o.get("gridlines", not cat):
        grid = ('<c:majorGridlines><c:spPr><a:ln w="6350">'
                '<a:solidFill><a:srgbClr val="D9D9D9"/></a:solidFill></a:ln>'
                '</c:spPr></c:majorGridlines>')
    title = ""
    if o.get("title"):
        title = ('<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p>'
                 '<a:r><a:t>%s</a:t></a:r></a:p></c:rich></c:tx>'
                 '<c:overlay val="0"/></c:title>' % esc(o["title"]))
    num = ""
    if o.get("numFmt"):
        num = ('<c:numFmt formatCode="%s" sourceLinked="0"/>' % esc(o["numFmt"]))
    scaling = '<c:scaling><c:orientation val="%s"/>' % (
        "maxMin" if o.get("reverse") else "minMax")
    if o.get("max") is not None:
        scaling += '<c:max val="%s"/>' % o["max"]
    if o.get("min") is not None:
        scaling += '<c:min val="%s"/>' % o["min"]
    if o.get("log_base"):
        scaling += '<c:logBase val="%s"/>' % o["log_base"]
    scaling += "</c:scaling>"
    body = ('<c:axId val="%d"/>%s<c:delete val="%d"/><c:axPos val="%s"/>%s%s%s'
            '<c:majorTickMark val="out"/><c:minorTickMark val="none"/>'
            '<c:tickLblPos val="%s"/>'
            '<c:crossAx val="%d"/><c:crosses val="%s"/>'
            % (ax_id, scaling, 1 if delete else 0, pos, grid, title, num,
               "nextTo" if o.get("tick_labels", True) else "none", cross_id,
               crosses or o.get("crosses", "autoZero")))
    if not cat:
        body += '<c:crossBetween val="between"/>'
        if o.get("majorUnit") is not None:
            body += '<c:majorUnit val="%s"/>' % o["majorUnit"]
    return "<c:%s>%s</c:%s>" % (tag, body, tag)


def _chart_dtable(opts) -> str:
    """`c:dTable` — the value table Word can draw under a bar / line plot."""
    if not opts or not opts.get("data_table"):
        return ""
    return ('<c:dTable><c:showHorzBorder val="1"/><c:showVertBorder val="1"/>'
            '<c:showOutline val="1"/><c:showKeys val="1"/></c:dTable>')


def _chart_group_xml(fam, series, categories, num_fmt, colors, gradient,
                     labels, o, ids, indices=None):
    """One `<c:*Chart>` group in `CT_PlotArea`, in that family's child order.

    `CT_PlotArea` is a repeating choice of chart groups followed by axes —
    that is how combo charts (bar + line, two axis pairs) are expressed.
    """
    meta = CHART_KINDS[fam]
    group = meta["group"]
    idxs = list(range(len(series))) if indices is None else list(indices)
    sizes = o.get("sizes")
    if sizes is None and series:
        sizes = series[0].get("sizes")
    sers = "".join(
        _chart_ser(fam, i, s, categories, num_fmt,
                   colors=colors, gradient=gradient, labels=labels,
                   smooth=bool(o.get("smooth")), alpha=o.get("alpha"),
                   x_values=o.get("x_values"), sizes=sizes,
                   trendline=o.get("trendline"), err_bars=o.get("err_bars"),
                   marker_symbol=o.get("marker_symbol"),
                   marker_size=o.get("marker_size"), index=idx)
        for i, (s, idx) in enumerate(zip(series, idxs)))
    ax = "".join('<c:axId val="%d"/>' % a for a in ids)
    ax3 = ax + '<c:axId val="333333333"/>'
    vary = '<c:varyColors val="%d"/>' % (1 if meta.get("vary_colors") else 0)

    if fam in ("bar", "barh", "bar3d"):
        inner = ('<c:barDir val="%s"/><c:grouping val="%s"/>%s%s'
                 '<c:gapWidth val="%d"/>'
                 % (meta["bar_dir"], o.get("grouping", "clustered"), vary, sers,
                    int(o.get("gap_width", 150))))
        if o.get("overlap") is not None:
            inner += '<c:overlap val="%d"/>' % int(o["overlap"])
        if fam == "bar3d":
            inner += '<c:gapDepth val="%d"/>' % int(o.get("gap_depth", 100))
            if o.get("shape"):
                inner += '<c:shape val="%s"/>' % o["shape"]
        inner += ax3 if fam == "bar3d" else ax
    elif fam in ("pie", "doughnut", "ofpie", "pie3d"):
        inner = vary + sers
        if fam == "ofpie":
            inner = ('<c:ofPieType val="%s"/>' % o.get("of_pie_type", "bar")) + inner
        inner += '<c:firstSliceAng val="%d"/>' % int(o.get("first_slice_ang", 0))
        if fam == "doughnut":
            inner += '<c:holeSize val="%d"/>' % int(o.get("hole_size", 55))
        if fam == "ofpie":
            inner += ('<c:gapWidth val="%d"/><c:splitType val="%s"/>'
                      '<c:splitPos val="%d"/><c:secondPieSize val="%d"/>'
                      '<c:serLines><c:spPr><a:ln w="9525">'
                      '<a:solidFill><a:srgbClr val="7F7F7F"/></a:solidFill>'
                      '</a:ln></c:spPr></c:serLines>'
                      % (int(o.get("gap_width", 150)), o.get("split_type", "pos"),
                         int(o.get("split_pos", 3)),
                         int(o.get("second_pie_size", 75))))
    elif fam == "radar":
        inner = ('<c:radarStyle val="%s"/>%s%s' % (
            o.get("radar_style", "marker"), vary, sers)) + ax
    elif fam in ("line", "line3d"):
        inner = ('<c:grouping val="%s"/>%s%s<c:marker val="1"/>'
                 % (o.get("grouping", "standard"), vary, sers))
        inner += ax3 if fam == "line3d" else ax
    elif fam in ("area", "area3d"):
        inner = ('<c:grouping val="%s"/>%s%s'
                 % (o.get("grouping", "standard"), vary, sers))
        if fam == "area3d":
            inner += '<c:gapDepth val="%d"/>' % int(o.get("gap_depth", 100))
            inner += ax3
        else:
            inner += ax
    elif fam == "scatter":
        inner = ('<c:scatterStyle val="%s"/>%s%s'
                 % (o.get("scatter_style", "lineMarker"), vary, sers)) + ax
    elif fam == "bubble":
        inner = vary + sers
        inner += '<c:bubbleScale val="%d"/>' % int(o.get("bubble_scale", 100))
        inner += ax
    elif fam == "stock":
        inner = sers
        if o.get("hi_low_lines", True):
            inner += '<c:hiLowLines/>'
        if o.get("up_down_bars", False):
            inner += ('<c:upDownBars><c:gapWidth val="150"/>'
                      '<c:upBars><c:spPr><a:solidFill><a:srgbClr val="E74C3C"/>'
                      '</a:solidFill></c:spPr></c:upBars>'
                      '<c:downBars><c:spPr><a:solidFill><a:srgbClr val="27AE60"/>'
                      '</a:solidFill></c:spPr></c:downBars></c:upDownBars>')
        inner += ax
    elif fam == "surface3d":
        inner = ('<c:wireframe val="%d"/>%s<c:gapDepth val="%d"/>'
                 % (1 if o.get("wireframe") else 0, sers,
                    int(o.get("gap_depth", 100)))) + ax3
    else:
        raise ValueError("no group builder for %s" % fam)
    return "<c:%s>%s</c:%s>" % (group, inner, group)


def _chart_axes_xml(kind, o, combo=False) -> str:
    """Axis set for a plot area: none / cartesian / XY / radar / 3D.

    A combo chart adds a second, right-hand value axis (`crosses=max`) and
    a hidden category axis, which is exactly what Excel writes for
    "柱形图 + 折线图 次坐标轴".
    """
    va, ca = o.get("val_axis"), o.get("cat_axis")
    if kind is None:
        out = ""
    elif kind == "xy":
        out = (_chart_axis("valAx", 111111111, 222222222, "l", va)
               + _chart_axis("valAx", 222222222, 111111111, "b", ca, cat=True))
    elif kind == "3d":
        out = (_chart_axis("catAx", 111111111, 222222222, "b", ca, cat=True)
               + _chart_axis("valAx", 222222222, 111111111, "l", va)
               + _chart_axis("serAx", 333333333, 111111111, "b", None, cat=True))
    else:  # cartesian / radar share catAx + valAx
        out = (_chart_axis("catAx", 111111111, 222222222, "b", ca, cat=True)
               + _chart_axis("valAx", 222222222, 111111111, "l", va))
    if combo:
        co = o.get("combo") or {}
        out += (_chart_axis("catAx", 333333333, 444444444, "b", None, cat=True,
                            crosses="max", delete=True)
                + _chart_axis("valAx", 444444444, 333333333, "r",
                              co.get("val_axis"), crosses="max"))
    return out


def _chart_view3d(o) -> str:
    """`<c:view3D>` must precede `<c:plotArea>` inside `<c:chart>`."""
    # `view3D: {}` means "on, with defaults" — an empty dict is a request,
    # not an absence. Only None / omitted disables the 3D view.
    if o.get("view3d") is None:
        return ""
    v = o["view3d"] if isinstance(o["view3d"], dict) else {}
    return ('<c:view3D><c:rotX val="%d"/><c:rotY val="%d"/>'
            '<c:depthPercent val="%d"/><c:rAngAx val="1"/></c:view3D>'
            % (int(v.get("rot_x", 20)), int(v.get("rot_y", 20)),
               int(v.get("depth", 100))))


def chart_part(categories, series, title: str = "", relation_id: str = "rIdChartData",
               kind: str = "bar", opts=None) -> str:
    """A single-plot chart part with cached values, valid for every family.

    Cached values matter: without them Word shows an empty plot until the
    embedded workbook is loaded — and the embedded workbook is what makes
    "编辑数据" work, so both halves have to agree on the cell addresses.

    `opts` (all optional):
      labels       dict — show_val / show_cat_name / show_percent / show_ser_name
                   / numFmt / position / size / color / separator / leader_lines
      legend       "b" | "r" | "l" | "t" | "tr" | "none"
      colors       list of hex — series colour, or per-point colour for pie
      gradient     list of hex, or {from, to, angle}
      alpha        int — 0–100 opacity; filled radar needs it, otherwise the
                   second series paints over the first
      data_table   bool — draw the source table under the plot
      gap_width / overlap / hole_size / first_slice_ang / radar_style / smooth
      val_axis / cat_axis   dict — numFmt / min / max / majorUnit / title /
                   gridlines / tick_labels
      title_size   pt
    """
    o = dict(opts or {})
    fam = normalize_chart_kind(kind)
    meta = CHART_KINDS[fam]

    labels = o.get("labels")
    num_fmt = (labels or {}).get("numFmt") or (o.get("val_axis") or {}).get("numFmt") or "General"
    gradient = o.get("gradient")
    colors = o.get("colors")
    if fam in ("pie", "doughnut", "ofpie", "pie3d") and not colors:
        # One colour per slice, so `c:dPt` exists and the leader-line gradient
        # bands can be taken from the wedges' own palette.
        colors = [PIE_COLORS[i % len(PIE_COLORS)] for i in range(len(categories))]
    if (labels and fam in PIE_LABEL_FAMILIES
            and labels.get("leader_lines", True)
            and labels.get("leader_lines") != LEADER_SLICE_MODE):
        labels = dict(labels)
        # Colour the single series-level line with hard-edged bands ordered by
        # the callouts' vertical position. An explicit `leader_color` (or a
        # caller-supplied `leader_bands`) wins and yields a flat colour.
        if (not labels.get("leader_bands")
                and labels.get("leader_color") in (None, "", "slice")):
            labels["leader_bands"] = leader_band_colors(
                series[0]["values"] if series else [], colors,
                float(o.get("first_slice_ang", 0)))
        o["labels"] = labels

    combo = o.get("combo")
    combo_idxs = []
    cfam = None
    if combo:
        cfam = normalize_chart_kind(combo.get("kind", "line"))
        if cfam in ("pie", "doughnut", "ofpie", "pie3d", "radar", "scatter",
                    "bubble", "stock"):
            raise ValueError("combo secondary chart cannot be %s" % cfam)
        combo_idxs = [int(i) for i in (combo.get("series") or [len(series) - 1])]
    # A series belongs to exactly one group. Leaving the combo series in the
    # main group as well makes WPS refuse to paint the whole chart.
    main_idxs = [i for i in range(len(series)) if i not in combo_idxs]
    groups = [_chart_group_xml(fam, [series[i] for i in main_idxs], categories,
                               num_fmt, colors, gradient, labels, o,
                               (111111111, 222222222), indices=main_idxs)]
    if combo:
        groups.append(_chart_group_xml(
            cfam, [series[i] for i in combo_idxs], categories, num_fmt,
            colors, gradient, combo.get("labels"), o,
            (333333333, 444444444), indices=combo_idxs))
    group_xml = "".join(groups)
    axes = _chart_axes_xml(meta["axes"], o, combo=bool(combo))

    legend = ""
    lpos = _LEGEND_POS.get(str(o.get("legend", "b")).lower(), "b")
    if str(o.get("legend", "b")).lower() != "none":
        legend = ('<c:legend><c:legendPos val="%s"/><c:overlay val="0"/></c:legend>'
                  % lpos)

    # A pinned plot rectangle. Only meaningful together with manual label
    # coordinates: the caller computed those against a known ring radius, and
    # an auto-sized plot area would move the ring out from under them.
    pa = o.get("plot_area")
    if pa:
        layout = ('<c:layout><c:manualLayout>'
                  '<c:layoutTarget val="inner"/>'
                  '<c:xMode val="factor"/><c:yMode val="factor"/>'
                  '<c:wMode val="factor"/><c:hMode val="factor"/>'
                  '<c:x val="%.4f"/><c:y val="%.4f"/>'
                  '<c:w val="%.4f"/><c:h val="%.4f"/>'
                  '</c:manualLayout></c:layout>'
                  % (float(pa.get("x", 0.34)), float(pa.get("y", 0.04)),
                     float(pa.get("w", 0.32)), float(pa.get("h", 0.92))))
    else:
        layout = "<c:layout/>"

    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<c:chartSpace xmlns:c="%s" xmlns:a="%s" xmlns:r="%s">'
        '<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>'
        '<c:chart>%s%s<c:plotArea>%s%s%s%s</c:plotArea>%s'
        '<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>'
        '<c:externalData r:id="%s"><c:autoUpdate val="0"/></c:externalData>'
        '</c:chartSpace>'
    ) % (NS["c"], NS["a"], NS["r"], _chart_title(title, o.get("title_size")),
         _chart_view3d(o), layout, group_xml, axes, _chart_dtable(o),
         legend, relation_id)


def minimal_xlsx(sheet_rows) -> bytes:
    """A minimal but valid .xlsx whose sheet holds `sheet_rows` (list of
    lists; strings become inline strings).

    Used as a chart's external data and as an OLE payload — Word and Excel
    both open it, and `zipfile` padding pushes the archive past 4 KB so the
    OLE writer can store it in the regular stream instead of the mini
    stream.
    """
    import io

    rows_xml = []
    for r_i, row in enumerate(sheet_rows, start=1):
        cells = []
        for c_i, val in enumerate(row):
            col = chr(ord("A") + c_i)
            if isinstance(val, str):
                cells.append('<c r="%s%d" t="inlineStr"><is><t>%s</t></is></c>'
                             % (col, r_i, esc(val)))
            else:
                cells.append('<c r="%s%d"><v>%s</v></c>' % (col, r_i, val))
        rows_xml.append('<row r="%d">%s</row>' % (r_i, "".join(cells)))
    sheet = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
             '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
             '<sheetData>%s</sheetData></worksheet>' % "".join(rows_xml))
    ct = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
          '<Default Extension="xml" ContentType="application/xml"/>'
          '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
          '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
          '</Types>')
    root_rels = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                 '<Relationships xmlns="%s">'
                 '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
                 '</Relationships>' % NS["rel"])
    wb = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
          'xmlns:r="%s"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets>'
          '</workbook>' % NS["r"])
    wb_rels = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
               '<Relationships xmlns="%s">'
               '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
               '</Relationships>' % NS["rel"])
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", ct)
        z.writestr("_rels/.rels", root_rels)
        z.writestr("xl/workbook.xml", wb)
        z.writestr("xl/_rels/workbook.xml.rels", wb_rels)
        z.writestr("xl/worksheets/sheet1.xml", sheet)
        z.comment = b"\x00" * 4200
    return buf.getvalue()


# --------------------------------------------------------------------------
# OLE2 compound file (for w:object → o:OLEObject)
# --------------------------------------------------------------------------

OLE_CT = "application/vnd.openxmlformats-officedocument.oleObject"
OLE_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject"


def ole_compound_file(stream_name: str, payload: bytes, pad_to: int = 4096) -> bytes:
    """Wrap `payload` in a one-stream OLE2 (CFB) container.

    Word's `<w:object>` points at a `oleObject.bin` that must be a real
    compound file; anything else and the double-click activation path can't
    find the payload. Single-stream is enough for an embedded workbook —
    only the FAT and directory are hand-built, everything else is the
    payload verbatim.
    """
    SECTOR = 512
    data = payload + b"\x00" * max(0, pad_to - len(payload))
    n_data = max((len(data) + SECTOR - 1) // SECTOR, 1)
    data = data.ljust(n_data * SECTOR, b"\x00")

    # sector 0 = FAT, sector 1 = directory, sectors 2.. = data
    fat = [0xFFFFFFFF] * 128
    fat[0] = 0xFFFFFFFD          # FATSECT
    fat[1] = 0xFFFFFFFE          # end of directory chain
    for i in range(n_data):
        fat[2 + i] = (3 + i) if i < n_data - 1 else 0xFFFFFFFE
    fat_bytes = b"".join(struct.pack("<I", v) for v in fat)

    def dir_entry(name, obj_type, start, size, color=1, child=0xFFFFFFFF):
        raw = name.encode("utf-16-le") + b"\x00\x00"
        entry = raw.ljust(64, b"\x00")
        entry += struct.pack("<H", len(raw))
        entry += struct.pack("<B", obj_type)
        entry += struct.pack("<B", color)
        entry += struct.pack("<III", 0xFFFFFFFF, 0xFFFFFFFF, child)
        entry += b"\x00" * 16                      # CLSID
        entry += struct.pack("<I", 0)              # state bits
        entry += struct.pack("<QQ", 0, 0)          # timestamps
        entry += struct.pack("<I", start)
        entry += struct.pack("<Q", size)
        assert len(entry) == 128, len(entry)
        return entry

    directory = (dir_entry("Root Entry", 5, 0xFFFFFFFE, 0, child=1)
                 + dir_entry(stream_name, 2, 2, len(payload))
                 + dir_entry("", 0, 0, 0, color=0)
                 + dir_entry("", 0, 0, 0, color=0))

    header = bytearray(512)
    header[0:8] = bytes.fromhex("D0CF11E0A1B11AE1")
    struct.pack_into("<H", header, 24, 0x003E)     # minor version
    struct.pack_into("<H", header, 26, 0x0003)     # major version (512-byte sectors)
    struct.pack_into("<H", header, 28, 0xFFFE)     # little-endian
    struct.pack_into("<H", header, 30, 0x0009)     # sector shift
    struct.pack_into("<H", header, 32, 0x0006)     # mini sector shift
    struct.pack_into("<I", header, 40, 0)          # directory sector count (v3: 0)
    struct.pack_into("<I", header, 44, 1)          # FAT sector count
    struct.pack_into("<I", header, 48, 1)          # first directory sector
    struct.pack_into("<I", header, 52, 0)          # transaction signature
    struct.pack_into("<I", header, 56, 4096)       # mini stream cutoff
    struct.pack_into("<I", header, 60, 0xFFFFFFFE) # first mini FAT sector
    struct.pack_into("<I", header, 64, 0)          # mini FAT count
    struct.pack_into("<I", header, 68, 0xFFFFFFFE) # first DIFAT sector
    struct.pack_into("<I", header, 72, 0)          # DIFAT count
    difat = [0] + [0xFFFFFFFF] * 108
    for i, v in enumerate(difat):
        struct.pack_into("<I", header, 76 + i * 4, v)

    return bytes(header) + fat_bytes + directory + data


def ole_object_paragraph(ole_rel_id: str, image_rel_id: str, program_id: str = "Package",
                         shape_id: str = "_x0000_i1031", name: str = "嵌入的对象",
                         width_pt: float = 216.0, height_pt: float = 72.0) -> str:
    """`<w:object>` holding an `o:OLEObject`.

    Two constraints drove this shape: ISO `CT_Object` only allows VML /
    `office` children plus `objectEmbed` — Word's own EMBED-field wrapping
    relies on a Microsoft extension schema and fails XSD validation, so the
    VML-preview form is used; and the VML shape must carry the same
    `ShapeID` the `o:OLEObject` references, or double-click activation
    can't find its target.
    """
    return (
        '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r>'
        '<w:object w:dxaOrig="4320" w:dyaOrig="1440">'
        '<v:shape id="%s" type="#_x0000_t75" style="width:%.1fpt;height:%.1fpt">'
        '<v:imagedata r:id="%s" o:title="%s"/></v:shape>'
        '<o:OLEObject Type="Embed" ProgID="%s" ShapeID="%s" DrawAspect="Icon" '
        'ObjectID="_%d" r:id="%s"/>'
        '</w:object></w:r></w:p>'
    ) % (shape_id, width_pt, height_pt, image_rel_id, esc(name), program_id,
         shape_id, next_id(), ole_rel_id)


# --------------------------------------------------------------------------
# Custom XML part
# --------------------------------------------------------------------------

CUSTOM_XML_CT = "application/vnd.openxmlformats-officedocument.customXmlProperties+xml"
CUSTOM_XML_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml"
CUSTOM_XML_PROPS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps"


def custom_xml_item(data_fields: dict, root_name: str = "project",
                    namespace: str = "urn:docx-master:customXml") -> str:
    """A business-data part stored alongside the document.

    Distinct from `docProps` (user-visible metadata): custom XML is the
    designed home for bound content controls and app data.
    """
    body = "".join("<%s>%s</%s>" % (k, esc(v), k) for k, v in data_fields.items())
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<%s xmlns="%s">%s</%s>' % (root_name, namespace, body, root_name))


def custom_xml_item_props(item_id: str = "{00000000-0000-0000-0000-000000000001}") -> str:
    paths = ('<ds:datastoreItem ds:itemID="%s" '
             'xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml">'
             '<ds:schemaRefs/></ds:datastoreItem>' % item_id)
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + paths


# --------------------------------------------------------------------------
# Glossary document (自动图文集 / Building Blocks / AutoText)
# --------------------------------------------------------------------------

GLOSSARY_CT = ("application/vnd.openxmlformats-officedocument."
               "wordprocessingml.document.glossary+xml")
GLOSSARY_REL = ("http://schemas.openxmlformats.org/officeDocument/2006/"
                "relationships/glossaryDocument")


def glossary_entry(name: str, blocks_xml: str, gallery: str = "autoTxt",
                   category: str = "General", auto_insert: bool = False) -> str:
    """One `<w:docPart>` building block (ISO 29500 transitional markup:
    `w:name` + `w:category/w:gallery` + `w:docPartBody`).

    `gallery` is the Building Blocks Organizer category the entry shows
    under — `autoTxt` (自动图文集/AutoText), `coverPg`, `tbls`, `pgNum`,
    `hdrs`, `ftrs`, `watermarks`, `txtBox`, `docParts`, ... `auto_insert`
    adds `<w:type w:val="autoExp"/>` (word-level auto-insert on typing);
    the default `normal` type is insert-on-demand via the gallery.
    """
    pr = '<w:docPartPr><w:name w:val="%s"/>' % esc(name)
    if category:
        pr += ('<w:category><w:name w:val="%s"/><w:gallery w:val="%s"/>'
               '</w:category>' % (esc(category), esc(gallery)))
    pr += '<w:types><w:type w:val="%s"/></w:types></w:docPartPr>' % (
        "autoExp" if auto_insert else "normal")
    return '<w:docPart>%s<w:docPartBody>%s</w:docPartBody></w:docPart>' % (
        pr, blocks_xml)


def glossary_part(entries_xml: str) -> str:
    """The whole `word/glossary/document.xml` part (CT_GlossaryDocument)."""
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
            '<w:glossaryDocument xmlns:w="%s" xmlns:r="%s" xmlns:mc="%s" '
            'xmlns:w14="%s"><w:docParts>%s</w:docParts></w:glossaryDocument>'
            % (NS["w"], NS["r"], NS["mc"], NS["w14"], entries_xml))


# --------------------------------------------------------------------------
# Index entry (XE), content control (SDT), bibliography (sources.xml)
# --------------------------------------------------------------------------

def xe_runs(term: str) -> str:
    """An `XE` index-entry field as a hidden complex-field run sequence.

    Appended to a body paragraph; the INDEX field picks these up on F9.
    Runs carry `w:vanish` so nothing renders even if a result run leaks in.
    """
    return ('<w:r><w:rPr><w:vanish/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r>'
            '<w:r><w:rPr><w:vanish/></w:rPr>'
            '<w:instrText xml:space="preserve"> XE "%s" </w:instrText></w:r>'
            '<w:r><w:rPr><w:vanish/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>'
            % esc(term))


# CT_DocPartGallery (wml.xsd ST_DocPartGallery) — the Building Blocks
# Organizer category an SDT `docPartObj` claims membership of, and the
# `gallery` value a glossary entry may declare. Exact XSD enumeration:
DOC_PART_GALLERY_VALUES = [
    "placeholder", "any", "default", "docParts", "coverPg", "eq", "ftrs",
    "hdrs", "pgNum", "tbls", "watermarks", "autoTxt", "txtBox", "pgNumT",
    "pgNumB", "pgNumMargins", "tblOfContents", "bib",
    "custQuickParts", "custCoverPg", "custEq", "custFtrs", "custHdrs",
    "custPgNum", "custTbls", "custWatermarks", "custAutoTxt", "custTxtBox",
    "custPgNumT", "custPgNumB", "custPgNumMargins", "custTblOfContents",
    "custBib", "custom1", "custom2", "custom3", "custom4", "custom5",
]


def sdt_paragraph(text: str, alias: str = "", tag: str = "",
                  style: str = "BodyText", dropdown=None,
                  doc_part_gallery=None) -> str:
    """A block-level rich-text content control (SDT) wrapping one paragraph.

    CT_SdtPr child order: rPr?, alias?, tag?, id?, then the control choice.
    No explicit choice element means Word treats it as plain rich text;
    `dropdown` (a list of {displayText, value}) turns it into a drop-down
    list control — that element sits in EG_SdtPrElement, right after `id`.
    `doc_part_gallery` marks the control as a Building Block instance
    (`w:docPartObj` + `w:docPartUnique`) — the "插入 → 文档部件" shape.
    `dropdown` and `doc_part_gallery` are two branches of the same
    CT_SdtPr choice element and are mutually exclusive.
    """
    pr = ""
    if alias:
        pr += '<w:alias w:val="%s"/>' % esc(alias)
    if tag:
        pr += '<w:tag w:val="%s"/>' % esc(tag)
    pr += '<w:id w:val="%d"/>' % next_id()
    if doc_part_gallery is not None:
        if dropdown:
            raise ValueError(
                "sdt: `dropdown` and `docPartGallery` are two branches of "
                "the same CT_SdtPr choice element — keep one.")
        if doc_part_gallery not in DOC_PART_GALLERY_VALUES:
            raise ValueError(
                "sdt: docPartGallery %r is not a CT_DocPartGallery value "
                "(valid: %s, ...)" % (doc_part_gallery,
                                      ", ".join(DOC_PART_GALLERY_VALUES[:12])))
        pr += ('<w:docPartObj><w:docPartGallery w:val="%s"/>'
               '<w:docPartUnique/></w:docPartObj>' % esc(doc_part_gallery))
    if dropdown:
        items = "".join('<w:listItem w:displayText="%s" w:value="%s"/>'
                        % (esc(str(i.get("displayText", ""))), esc(str(i.get("value", ""))))
                        for i in dropdown)
        pr += '<w:dropDownList>%s</w:dropDownList>' % items
    run = '<w:r><w:t xml:space="preserve">%s</w:t></w:r>' % esc(text) if text else ""
    return ('<w:sdt><w:sdtPr>%s</w:sdtPr>'
            '<w:sdtContent><w:p><w:pPr><w:pStyle w:val="%s"/></w:pPr>%s</w:p></w:sdtContent>'
            '</w:sdt>' % (pr, style, run))


BIB_NS = "http://schemas.openxmlformats.org/officeDocument/2006/bibliography"
SOURCES_CT = "application/vnd.openxmlformats-officedocument.customXmlSource+xml"
SOURCES_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/sources"

# CT_SourceType (shared-bibliography.xsd) is an UNORDERED unbounded choice of
# string fields + one Author slot — this list is the XSD's exact choice
# membership, used as a whitelist. Extra Word-UI fields that the ISO schema
# does NOT allow (Number -> Issue, State -> StateProvince, Country ->
# CountryRegion, Corporate-only roles like BookAuthor/Editor/Translator…
# which exist in Word's strict variant) are deliberately absent; keep to
# this list so both ISO-strict and Word-strict validation pass.
SOURCE_FIELD_WHITELIST = [
    "AbbreviatedCaseNumber", "AlbumTitle", "Author", "BookTitle",
    "Broadcaster", "BroadcastTitle", "CaseNumber", "ChapterNumber", "City",
    "Comments", "ConferenceName", "CountryRegion", "Court", "Day",
    "DayAccessed", "Department", "Distributor", "Edition", "Guid",
    "Institution", "InternetSiteTitle", "Issue", "JournalName", "LCID",
    "Medium", "Month", "MonthAccessed", "NumberVolumes", "Pages",
    "PatentNumber", "PeriodicalTitle", "ProductionCompany",
    "PublicationTitle", "Publisher", "RecordingNumber", "RefOrder",
    "Reporter", "ShortTitle", "StandardNumber", "StateProvince", "Station",
    "SourceType", "Tag", "Theater", "ThesisType", "Title", "Type", "URL",
    "Version", "Volume", "Year", "YearAccessed",
]
SOURCE_TYPES = {
    "ArticleInAPeriodical", "Book", "BookSection", "JournalArticle",
    "ConferenceProceedings", "Report", "SoundRecording", "Performance",
    "Art", "DocumentFromInternetSite", "InternetSite", "Film", "Interview",
    "Patent", "ElectronicSource", "Case", "Misc",
}


def is_corporate(name) -> bool:
    """True when `name` has to be written as `<b:Corporate>` rather than a
    `<b:Person>`.

    A dict says so explicitly (`{"corporate": "ISO/IEC JTC 1"}`). For a
    plain string, CJK personal names are at most a few characters, so
    anything longer than 4 characters is read as an organisation.
    """
    if isinstance(name, dict):
        return "corporate" in name
    return len(str(name)) > 4


def corporate_text(name) -> str:
    """The organisation name behind a corporate author entry."""
    if isinstance(name, dict):
        return str(name.get("corporate", ""))
    return str(name)


def _person(name):
    """The *children* of one `CT_PersonType` — Last / First / Middle.

    That is the whole content model of CT_PersonType: it has no Corporate
    child. A corporate name must go one level up, on CT_AuthorType, via
    `source_entry()` — writing `<b:Corporate>` inside `<b:Person>` produces
    a document that Word may repair and the XSD validator rejects.
    Accepts a dict ({last, first, middle}) or a string — a CJK-style
    string splits first char as surname, rest as given name.
    """
    if isinstance(name, dict):
        if "corporate" in name:
            raise ValueError(
                "_person() got a corporate name (%r). CT_PersonType accepts "
                "only Last/First/Middle — route organisations through "
                "is_corporate()/corporate_text() so they land on "
                "CT_AuthorType instead." % name["corporate"])
        parts = []
        for key, tag in (("last", "Last"), ("first", "First"), ("middle", "Middle")):
            if name.get(key):
                parts.append("<b:%s>%s</b:%s>" % (tag, esc(name[key]), tag))
        return "".join(parts)
    text = str(name)
    if is_corporate(text):
        raise ValueError(
            "_person() got a name longer than 4 characters (%r), which is "
            "read as a corporate author. CT_PersonType has no Corporate "
            "child — route it through is_corporate()/corporate_text()." % text)
    return "<b:Last>%s</b:Last><b:First>%s</b:First>" % (esc(text[:1]), esc(text[1:]))


def author_block(authors) -> str:
    """`<b:Author><b:Author>…</b:Author></b:Author>` for a list of people
    and/or organisations.

    People land in `<b:NameList>` as `<b:Person>` (Last/First/Middle);
    organisations land as `<b:Corporate>` — a direct child of
    CT_AuthorType, *not* of CT_PersonType. Both are valid children of the
    CT_AuthorType choice, so mixing them is fine.
    """
    persons, corporates = [], []
    for name in authors:
        if is_corporate(name):
            corporates.append("<b:Corporate>%s</b:Corporate>"
                              % esc(corporate_text(name)))
        else:
            persons.append("<b:Person>%s</b:Person>" % _person(name))
    inner = ""
    if persons:
        inner += "<b:NameList>%s</b:NameList>" % "".join(persons)
    inner += "".join(corporates)
    return ("<b:Author><b:Author>%s</b:Author></b:Author>" % inner)


def source_entry(tag: str, source_type: str, fields: dict,
                 authors=None) -> str:
    """One `<b:Source>` for word/sources.xml. `fields` keys are the b:
    element local names (Title / Year / Publisher / City / JournalName /
    Pages / URL / ...); anything outside SOURCE_FIELD_ORDER is rejected.
    Elements are emitted in CT_SourceType XSD order; authors land in their
    schema slot (after the string fields, before nothing — Author is late
    in the sequence)."""
    if source_type not in SOURCE_TYPES:
        raise ValueError("unknown b:SourceType %r; one of %s"
                         % (source_type, sorted(SOURCE_TYPES)))
    unknown = set(fields) - set(SOURCE_FIELD_WHITELIST)
    if unknown:
        raise ValueError("unknown source fields: %s (see SOURCE_FIELD_WHITELIST)"
                         % sorted(unknown))
    if "Tag" in fields or "SourceType" in fields or "Guid" in fields:
        raise ValueError("Tag / SourceType / Guid are managed by the op, "
                         "not by `fields`")

    def order_of(el_name):
        return SOURCE_FIELD_WHITELIST.index(el_name)

    parts = []
    parts.append((order_of("Tag"), "<b:Tag>%s</b:Tag>" % esc(tag)))
    parts.append((order_of("SourceType"),
                  "<b:SourceType>%s</b:SourceType>" % source_type))
    import uuid
    parts.append((order_of("Guid"),
                  "<b:Guid>{%s}</b:Guid>" % uuid.uuid4().hex.upper()))
    for k, v in fields.items():
        parts.append((order_of(k), "<b:%s>%s</b:%s>" % (k, esc(str(v)), k)))
    if authors:
        parts.append((order_of("Author"), author_block(authors)))
    parts.sort(key=lambda pair: pair[0])
    return "<b:Source>%s</b:Source>" % "".join(xml for _, xml in parts)


def sources_part(entries_xml: str) -> str:
    """Skeleton (or container) for word/sources.xml."""
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<b:Sources xmlns:b="%s" xmlns="%s">%s</b:Sources>'
            % (BIB_NS, BIB_NS, entries_xml))


# --------------------------------------------------------------------------
# Drop cap frame, nested table, custom document properties
# --------------------------------------------------------------------------

PROPS_FMTID = "{D5CDD505-2E9C-101B-9397-08002B2CF9AE}"
CUSTOM_PROPS_CT = "application/vnd.openxmlformats-officedocument.custom-properties+xml"
CUSTOM_PROPS_REL = ("http://schemas.openxmlformats.org/officeDocument/2006/"
                    "relationships/custom-properties")

_VT_TAG = {str: "lpwstr", bool: "bool", int: "i4", float: "r8"}


def custom_props_xml(properties: dict) -> str:
    """Skeleton for `docProps/custom.xml` (custom document properties).

    `properties` maps name -> value; str/bool/int/float map to the matching
    `vt:` type. pids start at 2 (1 is reserved by the format).
    """
    body = []
    pid = 2
    for name, value in properties.items():
        vt = _VT_TAG[type(value)] if type(value) in _VT_TAG else "lpwstr"
        if isinstance(value, bool):
            text = "true" if value else "false"
        else:
            text = esc(str(value))
        body.append('<property fmtid="%s" pid="%d" name="%s">'
                    "<vt:%s>%s</vt:%s></property>"
                    % (PROPS_FMTID, pid, esc(str(name)), vt, text, vt))
        pid += 1
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/'
            'custom-properties" xmlns:vt="http://schemas.openxmlformats.org/'
            'officeDocument/2006/docPropsVTypes">%s</Properties>' % "".join(body))


def nested_table(rows, widths=None, border_color: str = "808080",
                 header_fill: str = "", header_bold: bool = False) -> str:
    """A simple bordered `w:tbl` for nesting inside a table cell.

    `rows` is a list of row lists (str values rendered as plain runs).
    `widths` is per-column twips; omit for equal auto widths. OOXML requires
    a `w:tc` to end with a paragraph — the op inserts the table before the
    cell's last paragraph, which keeps that invariant.
    """
    ncols = max(len(r) for r in rows)
    if widths is None:
        widths = [2600] * ncols
    border = ('<w:%s w:val="single" w:sz="4" w:space="0" w:color="%s"/>'
              % (side, border_color) for side in
              ("top", "left", "bottom", "right", "insideH", "insideV"))
    grid = "".join('<w:gridCol w:w="%d"/>' % w_ for w_ in widths[:ncols])
    trs = []
    for i, row in enumerate(rows):
        fill = ('<w:shd w:val="clear" w:color="auto" w:fill="%s"/>' % header_fill
                if i == 0 and header_fill else "")
        rpr = "<w:rPr><w:b/></w:rPr>" if i == 0 and header_bold else ""
        tcs = []
        for c in row:
            tcs.append('<w:tc><w:tcPr><w:tcW w:w="%d" w:type="dxa"/>%s</w:tcPr>'
                       '<w:p><w:r>%s<w:t xml:space="preserve">%s</w:t></w:r></w:p>'
                       "</w:tc>" % (widths[min(len(tcs), ncols - 1, len(widths) - 1)], fill, rpr,
                                    esc(str(c))))
        trs.append("<w:tr>%s</w:tr>" % "".join(tcs))
    return ('<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>%s'
            "</w:tblBorders></w:tblPr><w:tblGrid>%s</w:tblGrid>%s</w:tbl>"
            % ("".join(border), grid, "".join(trs)))
