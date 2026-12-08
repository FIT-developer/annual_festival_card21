# 插畫資產

最終資產：`public/assets/mascots.png`。使用內建 imagegen 產生，1536 × 1024 RGBA，保留原始透明度；前端以 CSS 裁切顯示各格，沒有把圖中文字當成介面文字。

排列為三欄兩列：第一列黑熊、鯉魚、梅花；第二列珍奶、黑馬、透明空格。每格 512 × 512。圖像用於菜盤、首頁與結果卡片，中文名稱由 HTML 顯示。

## 產生提示詞

```text
Use case: illustration-story. Asset type: a production game UI mascot sprite atlas, one single transparent PNG canvas 1536x1024, precisely a THREE COLUMN by TWO ROW grid of equal 512x512 cells, no grid lines. Five cute Taiwanese annual dinner mascots with one empty cell. Layout strict: row1 col1 Taiwanese black bear head and upper chest with recognizable WHITE V chest mark, dark chocolate fur, smile and pink cheeks; row1 col2 plump red-and-white koi fish leaping with small turquoise splash; row1 col3 five-petaled pink/red plum blossom with yellow stamens and two little green leaves; row2 col1 adorable beige pearl milk tea takeaway cup with dark tapioca pearls and a brown straw, friendly smile; row2 col2 adorable dark brown/black horse head facing slightly left, round muzzle, flowing dark mane, cheerful expression; row2 col3 MUST stay completely empty transparent. Each mascot must be centered within its own cell, subject occupies about 65 percent of the cell so nothing can touch neighboring cells. Consistent charming storybook 3D-sticker illustration style, rounded shapes, delicate brown outlines, subtle soft highlights and shading, warm cream/coral/golden-orange accents, matches a joyous Taiwanese year end banquet. No text, letters, numbers, plates, ribbons, extra symbols, no photographic scene, no backdrop, no checkerboard baked in. Genuine transparent background, crisp silhouettes, readable at small icon sizes.
```
