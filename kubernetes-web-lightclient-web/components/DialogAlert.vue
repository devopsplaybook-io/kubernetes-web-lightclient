<template>
  <Teleport to="body">
    <dialog id="dialog-alert" class="app-dialog" open>
      <article>
        <header>
          {{ title }}
          <a
            href="#close"
            aria-label="Close"
            class="close"
            v-on:click.prevent="onClose()"
          ></a>
        </header>
        <div class="dialog-body">
          <p>{{ message }}</p>
        </div>
        <footer>
          <button v-on:click="onClose()">OK</button>
        </footer>
      </article>
    </dialog>
  </Teleport>
</template>

<script>
export default {
  props: {
    title: {
      type: String,
      default: "Information",
    },
    message: {
      type: String,
      default: "",
    },
  },
  emits: ["onClose"],
  data() {
    return {};
  },
  methods: {
    onClose() {
      this.$emit("onClose", {});
    },
  },
};
</script>

<style scoped>
#dialog-alert p {
  font-size: 1em;
  margin: 1em 0;
}
</style>