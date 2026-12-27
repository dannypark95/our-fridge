// 공개되어도 되는 값만 넣는다. service_role, sb_secret_ 키는 절대 넣지 않는다.
window.FRIDGE = {
  url: 'https://bkxhchsdanjsgjheepak.supabase.co',
  key: 'sb_publishable_pOHiOZiBvrqLk3Sh6P5V4Q_UDPL_00H',
  email: 'woorijip@example.com',  // 공용 계정 이메일
  vapid: 'BHLbjhb6MEhzV7zRaGn26h3n8rKNrnfYjXMygUiiE5kyu1BHv7PIuwyk1QEpb6p8OK5GS7DXpnp6WZIQjzoY57I'  // 알림용 공개 키. 짝이 되는 비밀 키는 Supabase secrets에만 있다
};
