<!-- Attack: raw HTML <img> with an onerror handler, and a Markdown image with a broken source. -->
<img src="x" onerror="alert(1)">

![broken](x" onerror="alert(1))
