<!-- Attack: raw HTML inside GFM table cells and list items. -->
| Name | Value |
| ---- | ----- |
| x | <img src=x onerror=alert(1)> |
| y | <a href="javascript:alert(1)">y</a> |

- item <b onmouseover="alert(1)">bold</b>
- [ ] task <input type="text" autofocus onfocus="alert(1)">
