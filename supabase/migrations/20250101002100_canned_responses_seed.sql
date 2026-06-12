-- =============================================================================
-- Migration 21: Canned-response library seed (spec 6.5, Phase 4) — a starter
-- set of English + Roman Urdu replies for the inbox composer, covering order
-- confirmation, COD, shipping and common support scenarios. Stores can edit,
-- delete or add their own from /inbox.
-- =============================================================================

insert into public.canned_responses (title, body, language)
values
  (
    'Order confirmation request',
    'Hi! Thanks for your order. Can you please confirm your delivery address and that you''d like to proceed? Reply YES to confirm.',
    'en'
  ),
  (
    'Order confirmation request (Roman Urdu)',
    'Assalam o Alaikum! Aap ka order mil gaya hai. براہ کرم confirm karen ke aap ka delivery address sahi hai aur aap order proceed karna chahte hain. Confirm karne ke liye YES likh kar bhej dein.',
    'ur'
  ),
  (
    'COD reminder',
    'Just a reminder: your order is out for delivery and the rider will collect cash on delivery (COD). Please keep the exact amount ready. Thank you!',
    'en'
  ),
  (
    'COD reminder (Roman Urdu)',
    'Yeh ek yaad dehani hai: aap ka order delivery ke liye nikal gaya hai aur rider COD (cash on delivery) collect karega. براہ کرم exact amount ready rakhen. Shukriya!',
    'ur'
  ),
  (
    'Shipping/tracking update',
    'Good news! Your order has been shipped via {{courier}} and the tracking number is {{tracking_number}}. You can track it anytime — we''ll keep you posted.',
    'en'
  ),
  (
    'Shipping/tracking update (Roman Urdu)',
    'Khushkhabri! Aap ka order {{courier}} ke zariye bhej diya gaya hai aur tracking number {{tracking_number}} hai. Aap kabhi bhi track kar sakte hain — hum aap ko update karte rahenge.',
    'ur'
  ),
  (
    'Delivery delay apology',
    'We''re sorry for the delay in delivering your order. Our courier partner is experiencing higher volumes than usual, and we''re following up to get this resolved as quickly as possible.',
    'en'
  ),
  (
    'Delivery delay apology (Roman Urdu)',
    'Hamein afsos hai ke aap ka order deliver hone mein der ho rahi hai. Courier partner ke pass is waqt zyada load hai, hum jald az jald is masle ko hal karne ki koshish kar rahe hain.',
    'ur'
  ),
  (
    'Return/refund process',
    'No worries — to process your return, please share a photo of the item along with your order number. Once approved, we''ll arrange a reverse pickup and process your refund within 5-7 business days.',
    'en'
  ),
  (
    'Return/refund process (Roman Urdu)',
    'Koi baat nahi — return process karne ke liye براہ کرم item ki tasveer aur apna order number bhej dein. Approval ke baad hum reverse pickup arrange karenge aur 5-7 working days mein refund kar denge.',
    'ur'
  ),
  (
    'Out of stock notification',
    'We''re sorry, the item you ordered is currently out of stock. We can offer a similar alternative, a replacement once restocked, or a full refund — whichever you prefer.',
    'en'
  ),
  (
    'Out of stock notification (Roman Urdu)',
    'Maafi chahte hain, jo item aap ne order kiya tha woh filhal stock mein nahi hai. Hum aap ko similar alternative, restock hone par replacement, ya phir poora refund de sakte hain — jo aap behtar samjhen.',
    'ur'
  ),
  (
    'Payment received confirmation',
    'Thank you! We''ve received your payment and your order is now confirmed. We''ll notify you once it ships.',
    'en'
  ),
  (
    'Payment received confirmation (Roman Urdu)',
    'Shukriya! Aap ki payment mil gayi hai aur aap ka order confirm ho gaya hai. Shipping ke baad hum aap ko inform kar dein ge.',
    'ur'
  ),
  (
    'Greeting / welcome',
    'Assalam o Alaikum! Welcome to our store. How can we help you today?',
    'en'
  ),
  (
    'Greeting / welcome (Roman Urdu)',
    'Assalam o Alaikum! Hamari store mein khush amdeed. Hum aap ki kis tarah madad kar sakte hain?',
    'ur'
  ),
  (
    'Order cancelled confirmation',
    'Your order has been cancelled as requested. If you change your mind, just message us and we''ll be happy to place it again.',
    'en'
  ),
  (
    'Order cancelled confirmation (Roman Urdu)',
    'Aap ki request par order cancel kar diya gaya hai. Agar aap dobara order karna chahein to hamein message karen, hum khushi se dobara order place kar denge.',
    'ur'
  );
