import { div, svg } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { closeOverlay, run, window } from 'herdr';
import { buildShortcutGroups } from './shortcuts-data.js';

function renderKeycaps(keys, mono, t) {
  return h_flex().gap(3).flex_none().items_center().children(
    keys.map(part =>
      div()
        .px(mono ? 7 : 5)
        .h(20)
        .flex()
        .items_center()
        .justify_center()
        .rounded(4)
        .bg(t.raised)
        .border(1)
        .border_color(t.border)
        .text_size(11)
        .font_medium()
        .text_color(t.foreground)
        .child(part),
    ),
  );
}

export function renderShortcutsDialog(t, overlayId) {
  const isMac = window()?.platform !== 'linux' && window()?.platform !== 'windows';
  const groups = buildShortcutGroups(isMac);

  return v_flex()
    .size_full()
    .bg(t.popover)
    .text_color(t.foreground)
    .child(
      h_flex()
        .h(44)
        .px(16)
        .flex_none()
        .items_center()
        .justify_between()
        .border_b(1)
        .border_color(t.border)
        .child(
          h_flex().gap(8).items_center()
            .child(svg('mods/remote-status/keyboard.svg').size(15).flex_none().text_color(t.accent))
            .child(div().text_size(13.5).font_semibold().text_color(t.foreground).child('Herdr Mods 常用快捷键')),
        )
        .child(
          div()
            .id('shortcuts-close')
            .size(24)
            .flex_none()
            .flex()
            .items_center()
            .justify_center()
            .rounded(6)
            .text_color(t.dim)
            .cursor_pointer()
            .hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click(() => closeOverlay(overlayId))
            .child(svg('mods/workspace-chrome/x.svg').size(13)),
        ),
    )
    .child(
      v_flex()
        .id('shortcuts-body')
        .flex_1()
        .min_h(0)
        .px(16)
        .py(12)
        .gap(14)
        .overflow_y_scrollbar()
        .children(
          groups.map((group, gi) =>
            v_flex()
              .flex_none()
              .gap(4)
              .when(gi > 0, el => el.pt(12).border_t(1).border_color(t.border))
              .child(div().px(6).pb(2).text_size(11).font_semibold().text_color(t.dim).child(group.title))
              .children(
                group.items.map((item, ii) => {
                  const row = h_flex()
                    .id(`shortcut-${gi}-${ii}`)
                    .px(8)
                    .py(6)
                    .gap(12)
                    .rounded(6)
                    .items_center()
                    .justify_between()
                    .child(
                      v_flex().flex_1().min_w(0).gap(2)
                        .child(div().text_size(12.5).font_medium().text_color(t.foreground).child(item.label))
                        .child(div().text_size(11).text_color(t.dim).truncate().child(item.desc)),
                    )
                    .child(renderKeycaps(item.keys, item.mono, t));
                  if (!item.action) return row;
                  return row
                    .cursor_pointer()
                    .hover(s => s.bg(t.hover))
                    .on_click(() => {
                      closeOverlay(overlayId);
                      run(item.action.name, item.action.args);
                    });
                }),
              ),
          ),
        ),
    )
    .child(
      h_flex()
        .h(34)
        .px(16)
        .flex_none()
        .items_center()
        .justify_between()
        .border_t(1)
        .border_color(t.border)
        .text_size(11)
        .text_color(t.dim)
        .child('点击带入口的条目可直接打开 · Esc 关闭')
        .child(
          div()
            .id('shortcuts-palette')
            .px(6)
            .py(2)
            .rounded(4)
            .cursor_pointer()
            .text_color(t.muted)
            .hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click(() => {
              closeOverlay(overlayId);
              run('app.palette');
            })
            .child('命令面板'),
        ),
    );
}
