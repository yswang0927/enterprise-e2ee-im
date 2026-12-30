import React, { useMemo, useState } from 'react';
import { InputGroup, Button } from '@blueprintjs/core';
import { useL10n } from '../l10n';

// 微信常用表情（以 Unicode 近似表示，配中文名称与搜索关键词）
// 格式: [unicode, 中文名, 搜索关键词]
const GROUPS = [
  {
    id: 'face',
    label: '笑脸',
    items: [
      ['😀', '微笑', 'smile 开心 高兴'],
      ['😃', '大笑', 'grin 开心'],
      ['😄', '开心', 'happy 笑'],
      ['😁', '露齿笑', 'beaming'],
      ['😆', '哈哈', 'laugh 大笑'],
      ['😅', '尴尬', 'sweat 汗 苦笑'],
      ['😂', '笑哭', 'joy 笑出眼泪'],
      ['🤣', '打滚', 'rofl 大笑'],
      ['🙂', '微笑', 'slight smile'],
      ['😊', '害羞', 'blush 脸红'],
      ['😉', '眨眼', 'wink'],
      ['😍', '花痴', 'heart eyes 喜欢'],
      ['🥰', '喜爱', 'love 爱'],
      ['😘', '飞吻', 'kiss 亲亲'],
      ['😋', '馋嘴', 'yum 好吃'],
      ['😎', '酷', 'cool 墨镜'],
      ['🤔', '思考', 'think 想'],
      ['😏', '得意', 'smirk 坏笑'],
      ['😒', '无语', 'unamused 不屑'],
      ['😌', '满足', 'relieved'],
      ['😪', '困', 'sleepy 想睡'],
      ['😴', '睡觉', 'sleep 睡'],
      ['😵', '晕', 'dizzy 眩晕'],
      ['🤯', '震惊', 'mind blown 炸'],
      ['😳', '脸红', 'flushed 害羞'],
      ['😱', '惊恐', 'scream 吓'],
      ['😨', '害怕', 'fear 怕'],
      ['😰', '冷汗', 'anxious 焦虑'],
      ['😥', '失望', 'disappointed'],
      ['😢', '流泪', 'cry 哭'],
      ['😭', '大哭', 'sob 哭'],
      ['😤', '生气', 'triumph 哼'],
      ['😡', '发怒', 'angry 愤怒'],
      ['🤬', '爆粗', 'swear 骂'],
      ['😾', '撇嘴', 'pouting 猫'],
      ['😬', '龅牙', 'grimace 尴尬'],
      ['😔', '难过', 'pensive 失落'],
      ['😞', '失落', 'disappointed'],
      ['😟', '担心', 'worried'],
      ['😣', '忍耐', 'persevere 痛苦'],
      ['😫', '累', 'tired 崩溃'],
      ['😮', '惊讶', 'wow 哦'],
      ['😲', '震惊', 'astonished'],
      ['😖', '抓狂', 'confounded 纠结'],
      ['😜', '调皮', 'wink tongue 吐舌'],
      ['😝', '吐舌', 'squint'],
      ['🤪', '疯', 'crazy 搞怪'],
      ['🤗', '拥抱', 'hug 抱抱'],
      ['🤭', '捂嘴笑', 'hand over mouth'],
      ['🤫', '嘘', 'shush 安静'],
      ['🤐', '闭嘴', 'zipper mouth'],
      ['😐', '面无表情', 'neutral 呆'],
      ['😑', '无语', 'expressionless'],
      ['😶', '沉默', 'no mouth'],
      ['😈', '坏笑', 'devil 恶魔'],
      ['😇', '天使', 'angel 善良'],
      ['🥺', '可怜', 'pleading 委屈 求'],
      ['🥹', '含泪', 'holding back tears'],
      ['😮‍💨', '叹气', 'sigh 累'],
      ['🫠', '融化', 'melting 崩溃'],
      ['🤡', '小丑', 'clown'],
      ['💩', '便便', 'poop 屎'],
      ['👻', '鬼', 'ghost'],
      ['💀', '骷髅', 'skull'],
      ['🤖', '机器人', 'robot']
    ]
  },
  {
    id: 'gesture',
    label: '手势',
    items: [
      ['👍', '强', 'thumbs up 赞 好'],
      ['👎', '差劲', 'thumbs down 差'],
      ['👌', 'OK', 'ok 好的'],
      ['✌️', '胜利', 'victory 耶'],
      ['🤞', '祈祷', 'fingers crossed 好运'],
      ['🤟', '爱你', 'love you'],
      ['🤘', '摇滚', 'rock'],
      ['👏', '鼓掌', 'clap 拍手'],
      ['🙌', '举双手', 'raised hands 欢呼'],
      ['🤝', '握手', 'handshake 合作'],
      ['🙏', '抱拳', 'pray 拜托 谢谢'],
      ['💪', '加油', 'muscle 肌肉 力量'],
      ['👊', '拳头', 'fist 碰拳'],
      ['✊', '握拳', 'raised fist 加油'],
      ['👋', '挥手', 'wave 再见 你好'],
      ['🖐️', '举手', 'hand'],
      ['👀', '看', 'eyes 围观'],
      ['🫶', '比心', 'heart hands 爱心'],
      ['🤙', '打电话', 'call me'],
      ['☝️', '第一', 'point up 一']
    ]
  },
  {
    id: 'heart',
    label: '爱心',
    items: [
      ['❤️', '爱心', 'red heart 红心 爱'],
      ['🧡', '橙心', 'orange heart'],
      ['💛', '黄心', 'yellow heart'],
      ['💚', '绿心', 'green heart'],
      ['💙', '蓝心', 'blue heart'],
      ['💜', '紫心', 'purple heart'],
      ['🤍', '白心', 'white heart'],
      ['💔', '心碎', 'broken heart 伤心'],
      ['💕', '爱情', 'two hearts Love'],
      ['💞', '心动', 'revolving hearts'],
      ['💓', '心跳', 'beating heart'],
      ['💖', '闪亮', 'sparkling heart'],
      ['💘', '一箭穿心', 'cupid'],
      ['💝', '礼物心', 'gift heart'],
      ['🌹', '玫瑰', 'rose 花'],
      ['💐', '花束', 'bouquet'],
      ['💋', '唇印', 'kiss mark 亲'],
      ['💯', '满分', 'hundred 100 赞']
    ]
  },
  {
    id: 'food',
    label: '食物',
    items: [
      ['🍚', '米饭', 'rice 饭'],
      ['🍜', '面条', 'ramen 面'],
      ['🍲', '火锅', 'hot pot'],
      ['🍔', '汉堡', 'burger'],
      ['🍟', '薯条', 'fries'],
      ['🍕', '披萨', 'pizza'],
      ['🍗', '鸡腿', 'chicken'],
      ['🍖', '烤肉', 'meat 肉'],
      ['🥟', '饺子', 'dumpling'],
      ['🍰', '蛋糕', 'cake'],
      ['🎂', '生日蛋糕', 'birthday'],
      ['🍩', '甜甜圈', 'donut'],
      ['🍫', '巧克力', 'chocolate'],
      ['🍬', '糖果', 'candy'],
      ['🍉', '西瓜', 'watermelon'],
      ['🍎', '苹果', 'apple'],
      ['🍓', '草莓', 'strawberry'],
      ['🍌', '香蕉', 'banana'],
      ['🍇', '葡萄', 'grapes'],
      ['🍑', '桃子', 'peach'],
      ['☕', '咖啡', 'coffee'],
      ['🍵', '茶', 'tea'],
      ['🧋', '奶茶', 'bubble tea'],
      ['🍺', '啤酒', 'beer 干杯'],
      ['🍻', '干杯', 'cheers'],
      ['🥂', '碰杯', 'clinking glasses'],
      ['🍷', '红酒', 'wine']
    ]
  },
  {
    id: 'nature',
    label: '动物自然',
    items: [
      ['🐶', '小狗', 'dog 狗'],
      ['🐱', '小猫', 'cat 猫'],
      ['🐭', '老鼠', 'mouse'],
      ['🐰', '兔子', 'rabbit'],
      ['🦊', '狐狸', 'fox'],
      ['🐻', '熊', 'bear'],
      ['🐼', '熊猫', 'panda'],
      ['🐯', '老虎', 'tiger'],
      ['🦁', '狮子', 'lion'],
      ['🐮', '牛', 'cow'],
      ['🐷', '猪', 'pig'],
      ['🐸', '青蛙', 'frog'],
      ['🐵', '猴子', 'monkey'],
      ['🐔', '鸡', 'chicken'],
      ['🐧', '企鹅', 'penguin'],
      ['🐢', '乌龟', 'turtle'],
      ['🐍', '蛇', 'snake'],
      ['🐙', '章鱼', 'octopus'],
      ['🐝', '蜜蜂', 'bee'],
      ['🦋', '蝴蝶', 'butterfly'],
      ['🌸', '樱花', 'flower 花'],
      ['🌈', '彩虹', 'rainbow'],
      ['☀️', '太阳', 'sun 晴'],
      ['🌙', '月亮', 'moon 晚安'],
      ['⭐', '星星', 'star'],
      ['⚡', '闪电', 'lightning'],
      ['🔥', '火', 'fire 热'],
      ['❄️', '雪花', 'snow 冷'],
      ['🌧️', '下雨', 'rain'],
      ['🌊', '海浪', 'wave 水']
    ]
  },
  {
    id: 'object',
    label: '物品符号',
    items: [
      ['🎉', '庆祝', 'party 恭喜 撒花'],
      ['🎊', '彩带', 'confetti'],
      ['🎈', '气球', 'balloon'],
      ['🎁', '礼物', 'gift 红包'],
      ['🧧', '红包', 'red envelope'],
      ['🏆', '奖杯', 'trophy 冠军'],
      ['🥇', '金牌', 'medal 第一'],
      ['⚽', '足球', 'soccer'],
      ['🏀', '篮球', 'basketball'],
      ['🏓', '乒乓球', 'ping pong'],
      ['🎱', '台球', 'billiards'],
      ['🎮', '游戏', 'game'],
      ['🎲', '骰子', 'dice'],
      ['🎯', '靶心', 'target 精准'],
      ['🎤', '麦克风', 'mic 唱歌'],
      ['🎧', '耳机', 'headphone 音乐'],
      ['🎵', '音乐', 'music'],
      ['📷', '相机', 'camera 拍照'],
      ['📱', '手机', 'phone'],
      ['💡', '灯泡', 'idea 灵感'],
      ['💣', '炸弹', 'bomb'],
      ['🔪', '刀', 'knife 菜刀'],
      ['🚀', '火箭', 'rocket 飞起'],
      ['🚗', '汽车', 'car'],
      ['✈️', '飞机', 'plane'],
      ['🏠', '家', 'home 房子'],
      ['✅', '对', 'check 正确'],
      ['❌', '错', 'cross 错误'],
      ['❓', '疑问', 'question 问号'],
      ['❗', '感叹', 'exclamation 感叹号'],
      ['💤', '睡觉', 'zzz 困'],
      ['🔔', '铃铛', 'bell 提醒']
    ]
  }
];

const ALL_EMOJIS = GROUPS.flatMap((g) =>
  g.items.map(([unicode, label, keywords]) => ({
    unicode,
    label,
    keywords,
    text: `${label} ${keywords} ${unicode}`.toLowerCase(),
    group: g.id
  }))
);

export default function EmojiPicker({ onSelect }) {
  const { t } = useL10n();
  const [query, setQuery] = useState('');

  const results = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return ALL_EMOJIS;
    return ALL_EMOJIS.filter((e) => tokens.every((tok) => e.text.includes(tok)));
  }, [query]);

  return (
    <div className="wc-emoji-picker">
      <div className="wc-emoji-picker-search">
        <InputGroup
          size="small"
          leftIcon="search"
          placeholder={t('Search emoji (Chinese / English)')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          rightElement={
            query ? (
              <Button
                icon="cross"
                variant="minimal"
                size="small"
                onClick={() => setQuery('')}
                title={t('Clear search')}
              />
            ) : undefined
          }
          autoFocus
        />
      </div>

      {results.length === 0 ? (
        <div className="wc-emoji-picker-empty">{t('No matching emoji')}</div>
      ) : (
        <div className="wc-emoji-grid">
          <div className="wc-emoji-grid-list">
            {results.map((e) => (
              <button
                key={`${e.group}-${e.unicode}`}
                type="button"
                className="wc-emoji-cell"
                title={`${e.label} · ${e.keywords.split(' ')[0]}`}
                aria-label={e.label}
                onClick={() => onSelect(e.unicode)}
              >
                {e.unicode}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
