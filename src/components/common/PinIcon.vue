<template>
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
  >
    <path
      d="M8.5 3.75h7l-.9 5 2.4 2.5v1.25H7v-1.25l2.4-2.5-.9-5Z"
      stroke="currentColor"
      stroke-width="1.55"
      stroke-linejoin="round"
      :fill="pinned ? 'currentColor' : 'none'"
      :fill-opacity="pinned ? 0.24 : 0"
    />
    <path
      d="M12 12.5v7.75"
      stroke="currentColor"
      stroke-width="1.55"
      stroke-linecap="round"
    />
  </svg>
</template>

<script setup>
defineProps({
  pinned: {
    type: Boolean,
    default: false
  }
})
</script>
