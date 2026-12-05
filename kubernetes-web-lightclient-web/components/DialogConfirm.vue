<template>
  <Teleport to="body">
    <dialog id="dialog-confirm" class="app-dialog" open>
      <article>
        <header>
          {{ title }}
          <a
            href="#close"
            aria-label="Close"
            class="close"
            v-on:click.prevent="onCancel()"
          ></a>
        </header>
        <div class="dialog-body">
          <p>{{ message }}</p>
        </div>
        <footer>
          <button class="secondary" v-on:click="onCancel()">Cancel</button>
          <button v-on:click="onConfirm()">Confirm</button>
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
      default: "Confirm",
    },
    message: {
      type: String,
      default: "Are you sure?",
    },
  },
  emits: ["onConfirm", "onCancel"],
  data() {
    return {};
  },
  methods: {
    onConfirm() {
      this.$emit("onConfirm", {});
    },
    onCancel() {
      this.$emit("onCancel", {});
    },
  },
};
</script>

<style scoped>
#dialog-confirm p {
  font-size: 1em;
  margin: 1em 0;
}
</style>