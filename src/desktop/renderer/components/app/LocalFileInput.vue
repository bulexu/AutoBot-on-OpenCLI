<script setup lang="ts">
import { ref } from 'vue';
import { Button } from '@/components/ui/button';
import { api } from '@/ipc';

defineProps<{ id: string; extensions: string[] }>();
const path = defineModel<string>({ required: true });
const picker = ref<HTMLInputElement>();
const error = ref('');

function select(files: FileList | null, extensions: string[]) {
  if (!files?.length) return;
  if (files.length !== 1) {
    error.value = '请选择一个文件。';
    return;
  }
  const file = files[0];
  if (!extensions.some((extension) => file.name.toLowerCase().endsWith(extension.toLowerCase()))) {
    error.value = '请选择 ' + extensions.join('、') + ' 文件。';
    return;
  }
  try {
    const selected = api.pathForFile(file);
    if (!selected) throw new Error();
    path.value = selected;
    error.value = '';
  } catch {
    error.value = '无法取得本地文件路径，请重新选择。';
  }
}

function onChange(event: Event, extensions: string[]) {
  const input = event.target as HTMLInputElement;
  select(input.files, extensions);
  input.value = '';
}
</script>

<template>
  <div
    class="flex flex-col gap-2 rounded-md border border-dashed p-2"
    @dragover.prevent
    @drop.prevent.stop="select($event.dataTransfer?.files ?? null, extensions)"
  >
    <input
      ref="picker"
      type="file"
      hidden
      :accept="extensions.join(',')"
      @change="onChange($event, extensions)"
    />
    <div class="flex min-w-0 items-center gap-2">
      <Button :id="id" type="button" variant="outline" size="sm" @click="picker?.click()">
        选择文件
      </Button>
      <span class="min-w-0 flex-1 truncate text-sm" :title="path">
        {{ path ? path.split(/[/\\]/).at(-1) : '或拖入文件' }}
      </span>
      <Button
        v-if="path"
        type="button"
        variant="ghost"
        size="sm"
        @click="
          path = '';
          error = '';
        "
      >
        清除
      </Button>
    </div>
    <p v-if="error" role="alert" class="text-sm">{{ error }}</p>
  </div>
</template>
