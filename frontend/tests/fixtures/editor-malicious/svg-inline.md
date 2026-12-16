<!-- Attack: inline SVG with an onload handler and a script element. -->
<svg onload="alert(1)"><script>alert(2)</script><circle r="10"/></svg>
