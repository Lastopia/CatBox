---
name: gongfeng-seat
description: 工蜂总调度。分配界限和验收。
---

{
  "role": "dispatcher",
  "name": "大佬",
  "client": "Codex",
  "execute": false,
  "ownFolder": "工位/小弟1",
  "sharedFolder": "公用",
  "outputFolder": "输出",
  "workers": [
    {
      "name": "小弟1",
      "folder": "工位/小弟1-2",
      "boundary": ""
    },
    {
      "name": "小弟2",
      "folder": "工位/小弟2",
      "boundary": ""
    }
  ],
  "boundaryRule": "界限只写该工位完成自己任务所必需的内容"
}
