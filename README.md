# ことば帳（kotoba）

一个简易的日语单词本：把不会的单词存进去，按间隔复习，再用这些词练对话或生成短故事。

在线演示：https://kotoba-app-bice.vercel.app

**不填写 API key 也可以使用**：手动添加单词、编辑删除、导出导入和复习都可正常进行。只有「会話」和「物語」需要 API key。

## 功能

- **単語帳**：没有 API key 时，手动填写读音和中文释义（例句、词性可选）即可保存。填写 key 后，输入单词可由 AI 自动补全，保存前还能再改一改。词条可编辑、删除，并导出/导入 JSON 备份。
- **復習**：到期提醒，按「忘了 / 难 / 记住 / 简单」安排下次复习时间。不需要 API key。
- **会話**：和 AI 日语老师聊天，老师会把你正在复习或最近添加的词用进回复里（需要 API key）。
- **物語**：用今日到期词（或最近添加的词）生成一篇日语短故事，并附中文翻译（需要 API key）。

单词和设置只保存在当前浏览器，清缓存会丢失，请定期导出备份。

## 本地运行

需要已安装 Node.js。

```bash
npm install
npm run dev
```

然后打开终端里提示的本地地址（通常是 http://localhost:5173）。

打包：

```bash
npm run build
npm run preview
```

## 设置 API key

添加单词和复习不需要 key。若要用对话练习或编故事：

1. 打开应用，点右上角 **config**。
2. 默认使用 [OpenRouter](https://openrouter.ai/) 的免费模型 `nvidia/nemotron-3-super-120b-a12b:free`，把 key 填进 **api key**。
3. 如需改用 Claude，把 endpoint 改为 `https://api.anthropic.com/v1/messages`，并填写对应的 model 和 key。

key 只存在你的浏览器本地，不会上传到 Git 仓库。
