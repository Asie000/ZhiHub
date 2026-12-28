from app.services.cleaner import (
    html_to_markdown,
    pin_to_markdown,
    plain_text_len,
)


def test_html_cleaner_formula_images_links_and_noscript():
    raw = """
    <div>
      <noscript><img src="https://pic1.zhimg.com/duplicate.jpg"></noscript>
      <p><img data-formula="E=mc^2" src="https://www.zhihu.com/equation?tex=x"></p>
      <p><img data-original="https://pic1.zhimg.com/original.jpg"
              data-actualsrc="https://pic1.zhimg.com/actual.jpg"
              src="data:image/gif;base64,placeholder"></p>
      <p><a href="https://link.zhihu.com/?target=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1">外链</a></p>
      <pre><code class="language-python">print("hi")</code></pre>
    </div>
    """
    markdown = html_to_markdown(raw)
    assert "duplicate.jpg" not in markdown
    assert "$E=mc^2$" in markdown
    assert "https://pic1.zhimg.com/original.jpg" in markdown
    assert "actual.jpg" not in markdown
    assert "data:image" not in markdown
    assert "https://example.com/a?b=1" in markdown
    assert 'print("hi")' in markdown


def test_cleaner_proxy_rewrites_image_and_keeps_formula():
    raw = '<p><img data-formula="x^2"></p><img src="https://pic2.zhimg.com/a.png">'
    markdown = html_to_markdown(raw, "http://127.0.0.1:8765/api/proxy/image")
    assert "$x^2$" in markdown
    assert "/api/proxy/image?url=https%3A%2F%2Fpic2.zhimg.com%2Fa.png" in markdown


def test_pin_blocks_and_origin_pin_are_recursive():
    pin = {
        "content": [
            {"type": "text", "text": "今天读到一段话"},
            {"type": "image", "url": "//pic1.zhimg.com/pin.jpg"},
            {"type": "link", "url": "https://example.com", "title": "资料"},
        ],
        "origin_pin": {
            "content": [{"type": "quote", "text": "原始观点"}]
        },
    }
    markdown = pin_to_markdown(pin)
    assert "今天读到一段话" in markdown
    assert "https://pic1.zhimg.com/pin.jpg" in markdown
    assert "[资料](https://example.com)" in markdown
    assert "> **转发自**" in markdown
    assert "> > 原始观点" in markdown


def test_pin_preview_rewrites_image_through_local_proxy():
    pin = {"content": [{"type": "image", "url": "https://pic1.zhimg.com/pin.jpg"}]}
    markdown = pin_to_markdown(pin, proxy_base="http://127.0.0.1:8765/api/proxy/image")
    assert "/api/proxy/image?url=https%3A%2F%2Fpic1.zhimg.com%2Fpin.jpg" in markdown


def test_plain_text_length_ignores_hidden_tags():
    raw = "<noscript>隐藏</noscript><p>正文&nbsp;内容</p><script>bad()</script>"
    assert plain_text_len(raw, "ANSWER") == len("正文 内容")
