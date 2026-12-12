<script setup lang="ts">
import Icon from '@/components/Icon.vue';
</script>

<template>
  <section class="bbi-page">
    <div class="bbi-page-head">
      <div class="stu-head">
        <h2 class="bbi-title bbi-title-sub">绘台</h2>
        <span class="stu-badge">筹备中</span>
      </div>
    </div>
    <hr class="bbi-rule" />

    <div class="stu-hero">
      <div class="stu-hero-icon">
        <Icon name="studio" :size="26" />
      </div>
      <div class="stu-hero-body">
        <h3 class="stu-hero-title">独立创作与精修空间</h3>
        <p class="stu-hero-desc">
          为了避免把重操作塞进狭小的聊天楼层弹窗（尤其是手机端），后续的进阶绘画与精细修图能力都会沉淀在这里，保持日常对话界面轻巧清爽。
        </p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.stu-head {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.stu-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 9px;
  border-radius: var(--bbi-radius-pill);
  color: var(--bbi-accent);
  background: var(--bbi-accent-soft);
}

.stu-hero {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 16px 18px;
  border: 1px solid var(--bbi-line);
  border-radius: var(--bbi-radius);
  background: var(--bbi-surface-2);
}

.stu-hero-icon {
  flex: 0 0 auto;
  width: 46px;
  height: 46px;
  border-radius: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--bbi-accent);
  background: var(--bbi-surface);
  border: 1px solid var(--bbi-line);
}

.stu-hero-body {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.stu-hero-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--bbi-ink);
}

.stu-hero-desc {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--bbi-ink-soft);
}
</style>
