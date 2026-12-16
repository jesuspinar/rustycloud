<!-- Attack: HTML comments and broken tags used to smuggle markup past a parser. -->
<!-- --><script>alert(1)</script><!-- -->

<!--> <img src=x onerror=alert(1)> -->

<style>body { display: none }</style>

<a href="javascript:alert(1)">raw anchor</a>
