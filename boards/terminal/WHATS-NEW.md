# What's New

## 1.0.1
- The cursor is a thin 2px bar, as in Windows Terminal and VS Code, instead of a block that covered the character under it and looked like overwrite mode. It takes the text color (white on dark themes) instead of the accent color. Programs that set their own cursor shape (vim, for example) still can.

## 1.0.0
- First release: local and remote terminal sessions with persistent page bindings, restored tabs, and visible agent access.
  A browser-style tab panel on the left narrows to an icon column; hover a tab there for its title and close button.
  New pages open with the panel collapsed, or at the last width you set.
- Terminal sessions now survive a board reload or a page move to another window (with a provider that supports it): the tab comes back with its screen and scrollback instead of ended.
